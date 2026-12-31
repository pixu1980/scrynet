const MARK_RE = /\p{Mark}/u;

function isCombining(char: string): boolean {
  return MARK_RE.test(char);
}

function isWideCodePoint(cp: number): boolean {
  return (
    cp >= 0x1100 &&
    (cp <= 0x115f ||
      cp === 0x2329 ||
      cp === 0x232a ||
      (cp >= 0x2e80 && cp <= 0xa4cf && cp !== 0x303f) ||
      (cp >= 0xac00 && cp <= 0xd7a3) ||
      (cp >= 0xf900 && cp <= 0xfaff) ||
      (cp >= 0xfe10 && cp <= 0xfe19) ||
      (cp >= 0xfe30 && cp <= 0xfe6f) ||
      (cp >= 0xff00 && cp <= 0xff60) ||
      (cp >= 0xffe0 && cp <= 0xffe6) ||
      (cp >= 0x1f300 && cp <= 0x1faff) ||
      (cp >= 0x20000 && cp <= 0x3fffd))
  );
}

/** Display width of one Unicode code point (combining = 0, CJK/emoji = 2). */
export function codePointWidth(cp: number): number {
  if (
    cp === 0 ||
    cp < 32 ||
    (cp >= 0x7f && cp < 0xa0) ||
    cp === 0x200b ||
    cp === 0x200c ||
    cp === 0x200d ||
    (cp >= 0x200e && cp <= 0x200f) ||
    (cp >= 0xfe00 && cp <= 0xfe0f) ||
    (cp >= 0x1f3fb && cp <= 0x1f3ff) ||
    (cp >= 0xe0100 && cp <= 0xe01ef)
  ) {
    return 0;
  }
  const char = String.fromCodePoint(cp);
  if (isCombining(char)) {
    return 0;
  }
  return isWideCodePoint(cp) ? 2 : 1;
}

/** Display width of a string as terminal columns. */
export function stringWidth(text: string): number {
  let width = 0;
  for (const char of text) {
    const cp = char.codePointAt(0);
    if (cp !== undefined) {
      width += codePointWidth(cp);
    }
  }
  return width;
}

/** Slice a string to fit within a maximum display width. */
export function sliceByWidth(text: string, maxWidth: number): string {
  if (maxWidth <= 0) {
    return "";
  }
  let out = "";
  let width = 0;
  for (const char of text) {
    const cp = char.codePointAt(0);
    if (cp === undefined) {
      continue;
    }
    const charWidth = codePointWidth(cp);
    if (width + charWidth > maxWidth) {
      break;
    }
    out += char;
    width += charWidth;
  }
  return out;
}

/** Pad a string on the right to a display column width. */
export function padEndWidth(text: string, width: number): string {
  const current = stringWidth(text);
  return current >= width ? text : `${text}${" ".repeat(width - current)}`;
}

/** Slice a display-column window from text (for marquee/tab overflow). */
export function sliceByWidthWindow(text: string, startCol: number, width: number): string {
  if (width <= 0) {
    return "";
  }
  let out = "";
  let column = 0;
  let used = 0;
  for (const char of text) {
    const cp = char.codePointAt(0);
    if (cp === undefined) {
      continue;
    }
    const charWidth = codePointWidth(cp);
    if (column + charWidth <= startCol) {
      column += charWidth;
      continue;
    }
    if (column < startCol) {
      column += charWidth;
      continue;
    }
    if (used + charWidth > width) {
      break;
    }
    out += char;
    used += charWidth;
    column += charWidth;
  }
  return out;
}
