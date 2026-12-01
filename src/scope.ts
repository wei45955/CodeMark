import * as vscode from 'vscode';

export interface CallSite {
  /** 完整调用表达式，如 h.handleDescribeEventCenterEvents */
  expr: string;
  /** 最后一段名字，如 handleDescribeEventCenterEvents */
  name: string;
  line: number;
  character: number;
}

const CALL_RE = /([A-Za-z_][A-Za-z0-9_]*(?:\s*\.\s*[A-Za-z_][A-Za-z0-9_]*)*)\s*\(/g;
const KEYWORDS = new Set([
  'if',
  'for',
  'switch',
  'select',
  'return',
  'func',
  'go',
  'defer',
  'make',
  'new',
  'len',
  'cap',
  'append',
  'panic',
  'recover',
  'range',
  'case',
  'type',
  'struct',
  'map',
  'chan',
  'interface',
]);

async function documentSymbols(uri: vscode.Uri): Promise<vscode.DocumentSymbol[]> {
  try {
    const symbols = await vscode.commands.executeCommand<vscode.DocumentSymbol[]>(
      'vscode.executeDocumentSymbolProvider',
      uri,
    );
    return symbols ?? [];
  } catch {
    return [];
  }
}

export async function enclosingSymbol(
  document: vscode.TextDocument,
  line: number,
): Promise<vscode.DocumentSymbol | undefined> {
  const symbols = await documentSymbols(document.uri);
  let found: vscode.DocumentSymbol | undefined;
  const walk = (list: vscode.DocumentSymbol[]): void => {
    for (const s of list) {
      if (s.range.start.line <= line && s.range.end.line >= line) {
        found = s;
        walk(s.children);
      }
    }
  };
  walk(symbols);
  return found;
}

function indentOf(text: string): number {
  const match = text.match(/^[\t ]*/);
  return match ? match[0].replace(/\t/g, '    ').length : 0;
}

/** Go 的 switch/case 不是符号，靠缩进向上找一层。 */
function caseScope(document: vscode.TextDocument, line: number): string[] {
  const anchorIndent = indentOf(document.lineAt(line).text);
  let switchLine = -1;
  for (let i = line - 1; i >= Math.max(0, line - 160); i -= 1) {
    const raw = document.lineAt(i).text;
    const text = raw.trim();
    if (!text) {
      continue;
    }
    const indent = indentOf(raw);
    if (/^(func|type|var|const)\b/.test(text) && indent === 0) {
      break;
    }
    if (indent < anchorIndent && /^switch\b/.test(text)) {
      switchLine = i;
      break;
    }
  }
  if (switchLine < 0) {
    return [];
  }
  let caseText: string | undefined;
  for (let i = switchLine + 1; i < line; i += 1) {
    const text = document.lineAt(i).text;
    const match = text.match(/^\s*case\s+(.+?):\s*(?:\/\/.*)?$/);
    if (match) {
      caseText = match[1].trim();
    }
  }
  const switchText = document.lineAt(switchLine).text.trim().replace(/\s*\{\s*$/, '');
  return caseText ? [switchText, `case ${caseText}`] : [switchText];
}

export async function describeScope(
  document: vscode.TextDocument,
  line: number,
): Promise<{ symbol?: string; scope: string[] }> {
  const symbol = await enclosingSymbol(document, line);
  const scope: string[] = [];
  if (symbol) {
    const kind = vscode.SymbolKind[symbol.kind] ?? 'symbol';
    scope.push(`${kind.toLowerCase()} ${symbol.name}`);
  }
  scope.push(...caseScope(document, line));
  return { symbol: symbol?.name, scope };
}

export function collectCalls(document: vscode.TextDocument, range: vscode.Range): CallSite[] {
  const out: CallSite[] = [];
  const seen = new Set<string>();
  const start = Math.max(0, range.start.line);
  const end = Math.min(document.lineCount - 1, range.end.line);
  for (let i = start; i <= end; i += 1) {
    const text = document.lineAt(i).text;
    CALL_RE.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = CALL_RE.exec(text)) !== null) {
      const expr = match[1];
      const name = expr.split('.').pop()!.trim();
      if (KEYWORDS.has(name)) {
        continue;
      }
      // 跳过声明行，如 func foo(...)
      const before = text.slice(0, match.index).trimEnd();
      if (/\bfunc$/.test(before) || /\btype$/.test(before)) {
        continue;
      }
      const key = `${name}@${i}`;
      if (seen.has(key)) {
        continue;
      }
      seen.add(key);
      out.push({ expr, name, line: i, character: match.index });
    }
  }
  return out;
}

function toLocation(item: vscode.Location | vscode.LocationLink): vscode.Location {
  const link = item as vscode.LocationLink;
  if (link && link.targetUri) {
    return new vscode.Location(link.targetUri, link.targetRange);
  }
  return item as vscode.Location;
}

export async function definitionAt(
  document: vscode.TextDocument,
  position: vscode.Position,
): Promise<vscode.Location | undefined> {
  const pick = (items: (vscode.Location | vscode.LocationLink)[] | undefined): vscode.Location | undefined => {
    if (!items || items.length === 0) {
      return undefined;
    }
    const locs = items.map(toLocation);
    const local = locs.find((l) => l.uri.scheme === 'file' || l.uri.scheme === 'vscode-remote');
    return local ?? locs[0];
  };
  try {
    const defs = await vscode.commands.executeCommand<(vscode.Location | vscode.LocationLink)[]>(
      'vscode.executeDefinitionProvider',
      document.uri,
      position,
    );
    const def = pick(defs);
    if (def) {
      return def;
    }
  } catch {
    // ignore
  }
  try {
    const impls = await vscode.commands.executeCommand<(vscode.Location | vscode.LocationLink)[]>(
      'vscode.executeImplementationProvider',
      document.uri,
      position,
    );
    return pick(impls);
  } catch {
    return undefined;
  }
}

export async function functionRange(
  document: vscode.TextDocument,
  line: number,
): Promise<vscode.Range | undefined> {
  const symbol = await enclosingSymbol(document, line);
  return symbol?.range;
}

export function resolveCallPosition(call: CallSite): vscode.Position {
  const lastDot = call.expr.lastIndexOf('.');
  const offset = lastDot >= 0 ? lastDot + 1 : 0;
  return new vscode.Position(call.line, call.character + offset + 1);
}
