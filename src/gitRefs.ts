import { execFile } from 'child_process';
import * as path from 'path';
import * as vscode from 'vscode';
import { GitRef } from './types';

const CACHE_TTL_MS = 10_000;
const HEAD_TTL_MS = 2_000;
const MAX_BUFFER = 32 * 1024 * 1024;

interface GitResult {
  code: number;
  stdout: string;
  stderr: string;
}

function runGit(cwd: string, args: string[]): Promise<GitResult> {
  return new Promise((resolve) => {
    execFile(
      'git',
      args,
      {
        cwd,
        timeout: 15000,
        maxBuffer: MAX_BUFFER,
        encoding: 'utf8',
        env: { ...process.env, GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0' },
      },
      (err, stdout, stderr) => {
        const code = err ? (typeof (err as NodeJS.ErrnoException).code === 'number' ? (err as unknown as { code: number }).code : 1) : 0;
        resolve({ code, stdout: stdout ?? '', stderr: stderr ?? '' });
      },
    );
  });
}

function firstLine(text: string): string {
  return text.split(/\r?\n/).map((l) => l.trim()).find(Boolean) ?? '';
}

export function describeRef(ref: GitRef): string {
  return ref.kind === 'branch' ? `分支 ${ref.name}` : `Commit ${ref.name}`;
}

export type GitReadResult = { ok: true; text: string } | { ok: false; error: string };

export type CheckoutResult =
  | { ok: true; previous?: string; branch: string }
  | { ok: false; error: string };

export interface FetchResult {
  branch: string;
  repo: string;
  remote?: string;
  ok: boolean;
  /** ff=已快进本地分支；remote-only=只更新远程跟踪；current=当前分支需手动 pull；ff-rejected=非快进 */
  local?: 'ff' | 'remote-only' | 'current' | 'ff-rejected';
  error?: string;
}

/**
 * 只读访问 git 对象：git show <ref>:<path>，绝不 checkout / 切换分支。
 * 分支每次按 refs/heads/<name> 重新解析，跟随最新 tip。
 */
export class GitRefReader implements vscode.Disposable {
  private readonly cache = new Map<string, { at: number; text: string }>();
  private readonly headCache = new Map<string, { at: number; value?: string }>();
  private readonly branchCache = new Map<
    string,
    { at: number; value?: { spec: string; remote?: string; branch: string } }
  >();
  private readonly repoCache = new Map<string, string | null>();

  constructor(private readonly root: vscode.Uri) {}

  invalidate(): void {
    this.cache.clear();
    this.branchCache.clear();
    this.headCache.clear();
  }

  dispose(): void {
    this.cache.clear();
    this.branchCache.clear();
    this.headCache.clear();
    this.repoCache.clear();
  }

  /** 从文件往上找最近的 .git（目录或 worktree 的 .git 文件）。 */
  async repoRootFor(relFile: string): Promise<string | undefined> {
    const abs = path.resolve(this.root.fsPath, relFile);
    let dir = path.dirname(abs);
    const visited: string[] = [];
    while (true) {
      if (this.repoCache.has(dir)) {
        const cached = this.repoCache.get(dir) ?? null;
        for (const d of visited) {
          this.repoCache.set(d, cached);
        }
        return cached ?? undefined;
      }
      visited.push(dir);
      try {
        await vscode.workspace.fs.stat(vscode.Uri.file(path.join(dir, '.git')));
        this.repoCache.set(dir, dir);
        for (const d of visited) {
          this.repoCache.set(d, dir);
        }
        return dir;
      } catch {
        const parent = path.dirname(dir);
        if (parent === dir) {
          break;
        }
        dir = parent;
      }
    }
    // 不缓存“不是仓库”的结果：git init 可能发生在扩展启动之后
    return undefined;
  }

  async branches(relFile: string): Promise<string[]> {
    const repo = await this.repoRootFor(relFile);
    if (!repo) {
      return [];
    }
    // 本地 + 远程跟踪都列出来；远程显示成 origin/xxx
    const result = await runGit(repo, ['for-each-ref', '--format=%(refname:short)', 'refs/heads', 'refs/remotes']);
    if (result.code !== 0) {
      return [];
    }
    return [
      ...new Set(
        result.stdout
          .split(/\r?\n/)
          .map((l) => l.trim())
          .filter((l) => l && !l.endsWith('/HEAD')),
      ),
    ];
  }

  private async remotes(repo: string): Promise<string[]> {
    const result = await runGit(repo, ['remote']);
    if (result.code !== 0) {
      return [];
    }
    return result.stdout
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
  }

  private branchTarget(name: string, remotes: string[]): { remote?: string; branch: string } {
    const explicit = remotes.find((remote) => name.startsWith(`${remote}/`));
    if (explicit) {
      return { remote: explicit, branch: name.slice(explicit.length + 1) };
    }
    return { branch: name };
  }

  private async verifyRef(repo: string, spec: string): Promise<boolean> {
    const result = await runGit(repo, ['rev-parse', '--verify', '--quiet', spec]);
    return result.code === 0;
  }

  /** 本地分支优先，没有则找 origin/其它远程的远程跟踪分支；不发起网络请求。 */
  async resolveBranch(
    repo: string,
    name: string,
  ): Promise<{ spec: string; remote?: string; branch: string } | undefined> {
    const cacheKey = `${repo}|${name}`;
    const cached = this.branchCache.get(cacheKey);
    if (cached && Date.now() - cached.at < CACHE_TTL_MS) {
      return cached.value;
    }
    const resolved = await this.resolveBranchUncached(repo, name);
    this.branchCache.set(cacheKey, { at: Date.now(), value: resolved });
    return resolved;
  }

  private async resolveBranchUncached(
    repo: string,
    name: string,
  ): Promise<{ spec: string; remote?: string; branch: string } | undefined> {
    if (await this.verifyRef(repo, `refs/heads/${name}`)) {
      return { spec: `refs/heads/${name}`, branch: name };
    }
    const remotes = await this.remotes(repo);
    const target = this.branchTarget(name, remotes);
    if (target.remote) {
      const spec = `refs/remotes/${target.remote}/${target.branch}`;
      return (await this.verifyRef(repo, spec))
        ? { spec, remote: target.remote, branch: target.branch }
        : undefined;
    }
    const ordered = ['origin', ...remotes.filter((remote) => remote !== 'origin')];
    for (const remote of ordered) {
      if (!remotes.includes(remote)) {
        continue;
      }
      const spec = `refs/remotes/${remote}/${name}`;
      if (await this.verifyRef(repo, spec)) {
        return { spec, remote, branch: name };
      }
    }
    return undefined;
  }

  async currentBranchOfRepo(repo: string): Promise<string | undefined> {
    const cached = this.headCache.get(repo);
    if (cached && Date.now() - cached.at < HEAD_TTL_MS) {
      return cached.value;
    }
    const result = await runGit(repo, ['rev-parse', '--abbrev-ref', 'HEAD']);
    const raw = result.code === 0 ? result.stdout.trim() : '';
    const value = raw && raw !== 'HEAD' ? raw : undefined;
    this.headCache.set(repo, { at: Date.now(), value });
    return value;
  }

  async currentBranch(relFile: string): Promise<string | undefined> {
    const repo = await this.repoRootFor(relFile);
    return repo ? this.currentBranchOfRepo(repo) : undefined;
  }

  /**
   * 显式 checkout：只在不脏、目标分支可安全切过去时执行。
   * 远程独有分支会创建本地跟踪分支；Commit 不走这里。
   */
  async checkoutRepo(repo: string, name: string): Promise<CheckoutResult> {
    const remotes = await this.remotes(repo);
    const target = this.branchTarget(name, remotes);
    const localName = target.branch;
    if (!localName) {
      return { ok: false, error: '分支名称为空' };
    }
    const previous = await this.currentBranchOfRepo(repo);
    if (previous === localName) {
      return { ok: true, previous, branch: localName };
    }

    const status = await runGit(repo, ['status', '--porcelain', '--untracked-files=no']);
    if (status.code !== 0) {
      return { ok: false, error: firstLine(status.stderr) || '无法读取工作区状态' };
    }
    if (status.stdout.trim()) {
      return { ok: false, error: '工作区有未提交改动，已拒绝 checkout，请先提交或 stash' };
    }

    let args: string[];
    if (await this.verifyRef(repo, `refs/heads/${localName}`)) {
      args = ['checkout', localName];
    } else {
      const remote = target.remote ?? (remotes.includes('origin') ? 'origin' : remotes[0]);
      if (!remote) {
        return { ok: false, error: '仓库没有配置远程，找不到本地分支' };
      }
      if (!(await this.verifyRef(repo, `refs/remotes/${remote}/${localName}`))) {
        return { ok: false, error: `本地和远程都没有分支：${localName}（先 fetch）` };
      }
      args = ['checkout', '-b', localName, '--track', `${remote}/${localName}`];
    }

    const result = await runGit(repo, args);
    if (result.code !== 0) {
      return { ok: false, error: firstLine(result.stderr) || 'checkout 失败' };
    }
    this.invalidate();
    return { ok: true, previous, branch: localName };
  }

  async checkout(relFile: string, name: string): Promise<CheckoutResult> {
    const repo = await this.repoRootFor(relFile);
    if (!repo) {
      return { ok: false, error: `不在 git 仓库内：${relFile}` };
    }
    return this.checkoutRepo(repo, name);
  }

  /**
   * 只更新远程跟踪分支，不创建/移动本地分支，也不碰工作区。
   * 因此不存在 ff 问题；本地分支要不要前进由用户自己决定。
   */
  async fetchBranches(items: { file: string; name: string }[]): Promise<FetchResult[]> {
    const results: FetchResult[] = [];
    const seen = new Set<string>();
    for (const item of items) {
      const repo = await this.repoRootFor(item.file);
      if (!repo) {
        results.push({ branch: item.name, repo: '', ok: false, error: `不在 git 仓库内：${item.file}` });
        continue;
      }
      const remotes = await this.remotes(repo);
      if (remotes.length === 0) {
        results.push({ branch: item.name, repo, ok: false, error: '仓库没有配置远程' });
        continue;
      }
      const target = this.branchTarget(item.name, remotes);
      const remote = target.remote ?? (remotes.includes('origin') ? 'origin' : remotes[0]);
      const key = `${repo}|${remote}|${target.branch}`;
      if (seen.has(key)) {
        continue;
      }
      seen.add(key);
      const label = `${remote}/${target.branch}`;
      // 1) 先更新远程跟踪分支；这里用 + 是正常的，远程跟踪本来就跟随 force-push
      const track = await runGit(repo, [
        'fetch',
        '--no-tags',
        remote,
        `+refs/heads/${target.branch}:refs/remotes/${remote}/${target.branch}`,
      ]);
      if (track.code !== 0) {
        results.push({
          branch: label,
          repo,
          remote,
          ok: false,
          error: firstLine(track.stderr) || 'fetch 失败',
        });
        continue;
      }

      const localRef = `refs/heads/${target.branch}`;
      if (!(await this.verifyRef(repo, localRef))) {
        results.push({ branch: label, repo, remote, ok: true, local: 'remote-only' });
        continue;
      }

      const current = (await runGit(repo, ['rev-parse', '--abbrev-ref', 'HEAD'])).stdout.trim();
      if (current === target.branch) {
        results.push({
          branch: label,
          repo,
          remote,
          ok: true,
          local: 'current',
          error: '当前分支已 checkout，未在后台更新；请手动 git pull --ff-only',
        });
        continue;
      }

      // 2) 本地分支只接受快进：不带 +，非快进 git 会拒绝，不会强推
      const ff = await runGit(repo, [
        'fetch',
        '--no-tags',
        remote,
        `refs/heads/${target.branch}:${localRef}`,
      ]);
      if (ff.code !== 0) {
        results.push({
          branch: label,
          repo,
          remote,
          ok: false,
          local: 'ff-rejected',
          error: firstLine(ff.stderr) || '本地分支无法快进，未更新',
        });
      } else {
        results.push({ branch: label, repo, remote, ok: true, local: 'ff' });
      }
    }
    this.invalidate();
    return results;
  }

  private validate(ref: GitRef): string | undefined {
    if (!ref.name) {
      return `${describeRef(ref)}：名称为空`;
    }
    if (ref.kind === 'commit' && !/^[0-9a-f]{6,40}$/i.test(ref.name)) {
      return `Commit 必须是至少 6 位十六进制：${ref.name}`;
    }
    return undefined;
  }

  async read(relFile: string, ref: GitRef): Promise<GitReadResult> {
    const invalid = this.validate(ref);
    if (invalid) {
      return { ok: false, error: invalid };
    }

    const repo = await this.repoRootFor(relFile);
    if (!repo) {
      return { ok: false, error: `不在 git 仓库内：${relFile}` };
    }
    const abs = path.resolve(this.root.fsPath, relFile);
    const repoRel = path.relative(repo, abs).split(path.sep).join('/');
    if (!repoRel || repoRel.startsWith('..')) {
      return { ok: false, error: `文件不在仓库内：${relFile}` };
    }

    let spec: string;
    if (ref.kind === 'branch') {
      const resolved = await this.resolveBranch(repo, ref.name);
      if (!resolved) {
        return {
          ok: false,
          error: `本地分支和远程跟踪都没有：${ref.name}（先 fetch，或点“拉取涉及的分支”）`,
        };
      }
      spec = resolved.spec;
    } else {
      spec = ref.name;
    }

    const key = `${repo}|${spec}|${repoRel}`;
    const cached = this.cache.get(key);
    if (cached && Date.now() - cached.at < CACHE_TTL_MS) {
      // 命中缓存就不再起 git 进程；分支 tip 变化由 validate 的 invalidate 负责。
      return { ok: true, text: cached.text };
    }

    if (ref.kind === 'commit') {
      const verify = await runGit(repo, ['rev-parse', '--verify', '--quiet', `${ref.name}^{commit}`]);
      if (verify.code !== 0) {
        return { ok: false, error: `${describeRef(ref)} 不存在（${relFile} 所在仓库）` };
      }
    }

    const show = await runGit(repo, ['show', `${spec}:${repoRel}`]);
    if (show.code !== 0) {
      const stderr = show.stderr.toLowerCase();
      const fileMissing =
        stderr.includes('exists on disk, but not in') ||
        stderr.includes('does not exist in') ||
        /path '.*' does not exist/.test(stderr);
      if (fileMissing) {
        return { ok: false, error: `${describeRef(ref)} 下没有文件：${repoRel}` };
      }
      return { ok: false, error: `读取 ${spec}:${repoRel} 失败：${firstLine(show.stderr) || '未知错误'}` };
    }

    this.cache.set(key, { at: Date.now(), text: show.stdout });
    return { ok: true, text: show.stdout };
  }
}
