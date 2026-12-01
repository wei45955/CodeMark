/** 全角/宽字符按 2 列计算，用于 CodeLens 单行截断。 */
export function isWideCodePoint(cp: number): boolean {
  return (
    (cp >= 0x1100 && cp <= 0x115f) ||
    (cp >= 0x2e80 && cp <= 0xa4cf && cp !== 0x303f) ||
    (cp >= 0xac00 && cp <= 0xd7a3) ||
    (cp >= 0xf900 && cp <= 0xfaff) ||
    (cp >= 0xfe30 && cp <= 0xfe6f) ||
    (cp >= 0xff00 && cp <= 0xff60) ||
    (cp >= 0xffe0 && cp <= 0xffe6) ||
    (cp >= 0x1f300 && cp <= 0x1faff)
  );
}

export function displayWidth(text: string): number {
  let width = 0;
  for (const ch of text) {
    width += isWideCodePoint(ch.codePointAt(0) ?? 0) ? 2 : 1;
  }
  return width;
}

/** 按显示宽度截断，超出加省略号。 */
export function truncateDisplay(text: string, maxWidth: number): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (maxWidth <= 0) {
    return '';
  }
  if (displayWidth(clean) <= maxWidth) {
    return clean;
  }
  let out = '';
  let width = 0;
  for (const ch of clean) {
    const w = isWideCodePoint(ch.codePointAt(0) ?? 0) ? 2 : 1;
    if (width + w > maxWidth - 1) {
      break;
    }
    out += ch;
    width += w;
  }
  return `${out.trimEnd()}…`;
}

function hexToHsl(hex: string): { h: number; s: number; l: number } {
  const value = hex.replace('#', '');
  const full = value.length === 3 ? value.split('').map((c) => c + c).join('') : value;
  const r = parseInt(full.slice(0, 2), 16) / 255;
  const g = parseInt(full.slice(2, 4), 16) / 255;
  const b = parseInt(full.slice(4, 6), 16) / 255;
  if ([r, g, b].some((n) => Number.isNaN(n))) {
    return { h: 0, s: 0, l: 0.5 };
  }
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  const d = max - min;
  if (d === 0) {
    return { h: 0, s: 0, l };
  }
  const s = d / (1 - Math.abs(2 * l - 1));
  let h: number;
  if (max === r) {
    h = ((g - b) / d) % 6;
  } else if (max === g) {
    h = (b - r) / d + 2;
  } else {
    h = (r - g) / d + 4;
  }
  h *= 60;
  if (h < 0) {
    h += 360;
  }
  return { h, s, l };
}

/** 分组色 -> 彩色圆点，用于 CodeLens 前缀（CodeLens 本身不支持自定义颜色）。 */
export function groupDot(color: string): string {
  const { h, s, l } = hexToHsl(color);
  if (s < 0.15 || (l > 0.85 && s < 0.25)) {
    return '⚪';
  }
  if (h < 15 || h >= 345) {
    return '🔴';
  }
  if (h < 45) {
    return '🟠';
  }
  if (h < 70) {
    return '🟡';
  }
  if (h < 160) {
    return '🟢';
  }
  if (h < 200) {
    return '🔵';
  }
  return '🟣';
}
