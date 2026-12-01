import { execFile } from 'child_process';
import * as path from 'path';
import * as vscode from 'vscode';
import { GitRef } from './types';

const CACHE_TTL_MS = 10_000;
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

/**
 * 只读访问 git 对象：git show <ref>:<path>，绝不 checkout / 切换分支。
 * 分支每次按 refs/heads/<name> 重新解析，跟随最新 tip。
 */
export class GitRefReader implements vscode.Disposable {
  private readonly cache = new Map<string, { at: number; text: string }>();
  private readonly repoCache = new Map<string, string | null>();

  constructor(private readonly root: vscode.Uri) {}

  invalidate(): void {
    this.cache.clear();
  }

  dispose(): void {
    this.cache.clear();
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
    for (const d of visited) {
      this.repoCache.set(d, null);
    }
    return undefined;
  }

  async branches(relFile: string): Promise<string[]> {
    const repo = await this.repoRootFor(relFile);
    if (!repo) {
      return [];
    }
    const result = await runGit(repo, ['for-each-ref', '--format=%(refname:short)', 'refs/heads']);
    if (result.code !== 0) {
      return [];
    }
    return result.stdout
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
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

    const spec = ref.kind === 'branch' ? `refs/heads/${ref.name}` : ref.name;
    const key = `${repo}|${spec}|${repoRel}`;
    const cached = this.cache.get(key);
    if (cached && Date.now() - cached.at < CACHE_TTL_MS) {
      // 命中缓存就不再起 git 进程；分支 tip 变化由 validate 的 invalidate 负责。
      return { ok: true, text: cached.text };
    }

    const verify = await runGit(repo, ['rev-parse', '--verify', '--quiet', ref.kind === 'commit' ? `${ref.name}^{commit}` : spec]);
    if (verify.code !== 0) {
      return { ok: false, error: `${describeRef(ref)} 不存在（${relFile} 所在仓库）` };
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
