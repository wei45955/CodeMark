import * as path from 'path';
import * as vscode from 'vscode';
import { normalizePath } from './schema';
import { Bookmark, GitRef, Resolution } from './types';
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

export function bookmarksForDocument(store: { bookmarks: Bookmark[] }, document: vscode.TextDocument): Bookmark[] {
  const file = fileOfUri(document.uri);
  if (!file) {
    return [];
  }
  const ref = refOfUri(document.uri);
  return store.bookmarks.filter(
    (b) => normalizePath(b.anchor.file) === file && sameRef(b.anchor.ref, ref),
  );
}
