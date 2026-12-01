import * as path from 'path';
import * as vscode from 'vscode';
import { normalizePath } from './schema';
import { Bookmark, GitRef, Resolution } from './types';
import { GitRefReader } from './gitRefs';
import { parseRefDocUri } from './refDocs';

export function sameRef(a?: GitRef, b?: GitRef): boolean {
  if (!a && !b) {
    return true;
  }
  if (!a || !b) {
    return false;
  }
  return a.kind === b.kind && a.name === b.name;
}

export function fileOfUri(uri: vscode.Uri): string | undefined {
  const info = parseRefDocUri(uri);
  if (info) {
    return normalizePath(info.file);
  }
  if (uri.scheme !== 'file' && uri.scheme !== 'vscode-remote') {
    return undefined;
  }
  const rel = vscode.workspace.asRelativePath(uri, false);
  if (!rel || path.isAbsolute(rel) || rel.startsWith('..')) {
    return undefined;
  }
  return normalizePath(rel);
}

export function refOfUri(uri: vscode.Uri): GitRef | undefined {
  return parseRefDocUri(uri)?.ref;
}

export async function bookmarksForDocument(
  store: { bookmarks: Bookmark[] },
  document: vscode.TextDocument,
  git: GitRefReader,
): Promise<Bookmark[]> {
  const file = fileOfUri(document.uri);
  if (!file) {
    return [];
  }
  const ref = refOfUri(document.uri);
  if (ref) {
    return store.bookmarks.filter(
      (b) => normalizePath(b.anchor.file) === file && sameRef(b.anchor.ref, ref),
    );
  }
  // 普通文件：无 ref 的书签 + 绑定到当前分支的 ref 书签
  const current = await git.currentBranch(file);
  return store.bookmarks.filter((b) => {
    if (normalizePath(b.anchor.file) !== file) {
      return false;
    }
    if (!b.anchor.ref) {
      return true;
    }
    if (b.anchor.ref.kind !== 'branch' || !current) {
      return false;
    }
    const name = b.anchor.ref.name;
    return name === current || name.endsWith(`/${current}`);
  });
}
