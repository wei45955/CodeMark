import * as vscode from 'vscode';
import { GitRefReader } from './gitRefs';
import { GitRef } from './types';

export const REF_SCHEME = 'codemark-ref';

export interface RefDocInfo {
  file: string;
  ref: GitRef;
}

export function refDocUri(file: string, ref: GitRef): vscode.Uri {
  const payload = encodeURIComponent(JSON.stringify({ file, ref }));
  return vscode.Uri.from({ scheme: REF_SCHEME, path: `/${file}`, query: payload });
}

export function parseRefDocUri(uri: vscode.Uri): RefDocInfo | undefined {
  if (uri.scheme !== REF_SCHEME) {
    return undefined;
  }
  try {
    const parsed = JSON.parse(decodeURIComponent(uri.query)) as RefDocInfo;
    if (!parsed?.file || !parsed.ref?.name) {
      return undefined;
    }
    const kind = parsed.ref.kind === 'commit' ? 'commit' : 'branch';
    return { file: parsed.file, ref: { kind, name: parsed.ref.name } };
  } catch {
    return undefined;
  }
}

/** 只读展示某个 ref 下的文件内容；不在文档里写任何东西。 */
export class RefDocumentProvider implements vscode.TextDocumentContentProvider, vscode.Disposable {
  private readonly emitter = new vscode.EventEmitter<vscode.Uri>();
  readonly onDidChange = this.emitter.event;

  constructor(private readonly git: GitRefReader) {}

  async provideTextDocumentContent(uri: vscode.Uri): Promise<string> {
    const info = parseRefDocUri(uri);
    if (!info) {
      return '// CodeMark: 无效的分支/Commit 文档';
    }
    const result = await this.git.read(info.file, info.ref);
    if (!result.ok) {
      return `// CodeMark: ${result.error}`;
    }
    return result.text;
  }

  refresh(): void {
    this.emitter.fire(vscode.Uri.from({ scheme: REF_SCHEME, path: '/' }));
  }

  dispose(): void {
    this.emitter.dispose();
  }
}
