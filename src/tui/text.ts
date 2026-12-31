import { codePointWidth, sliceByWidth, stringWidth } from "../render/width.js";

export function lineIndent(indent: string, text: string): string {
  return text.length > 0 ? `${indent}${text}` : "";
}

export function truncate(text: string, width: number): string {
  return stringWidth(text) > width ? sliceByWidth(text, width) : text;
}

export function stripAnsiText(text: string): string {
  let out = "";
  let index = 0;
  while (index < text.length) {
    const char = text[index] ?? "";
    if (char === "\x1b") {
      const next = text[index + 1] ?? "";
      if (next === "[") {
        index += 2;
        while (index < text.length) {
          const code = text.charCodeAt(index);
          index += 1;
          if (code >= 0x40 && code <= 0x7e) {
            break;
          }
        }
        continue;
      }
      if (next === "]") {
        index += 2;
        while (index < text.length) {
          const code = text.charCodeAt(index);
          if (code === 0x07) {
            index += 1;
            break;
          }
          if (code === 0x1b && (text[index + 1] ?? "") === "\\") {
            index += 2;
            break;
          }
          index += 1;
        }
        continue;
      }
      index += 2;
      continue;
    }
    out += char;
    index += 1;
  }
  return out;
}

/** Wrap a visible column range of an ANSI string in inverse video. */
export function applyInverseRange(text: string, startCol: number, endColExclusive: number): string {
  if (endColExclusive <= startCol) {
    return text;
  }
  let out = "";
  let visible = 0;
  let open = false;
  let index = 0;
  while (index < text.length) {
    const char = text[index] ?? "";
    if (char === "\x1b") {
      const next = text[index + 1] ?? "";
      if (next === "[") {
        let end = index + 2;
        while (end < text.length) {
          const code = text.charCodeAt(end);
          end += 1;
          if (code >= 0x40 && code <= 0x7e) {
            break;
          }
        }
        out += text.slice(index, end);
        index = end;
        continue;
      }
      if (next === "]") {
        let end = index + 2;
        while (end < text.length) {
          const code = text.charCodeAt(end);
          if (code === 0x07) {
            end += 1;
            break;
          }
          if (code === 0x1b && (text[end + 1] ?? "") === "\\") {
            end += 2;
            break;
          }
          end += 1;
        }
        out += text.slice(index, end);
        index = end;
        continue;
      }
      out += text.slice(index, index + 2);
      index += 2;
      continue;
    }
    if (!open && visible >= startCol) {
      out += "\x1b[7m";
      open = true;
    }
    if (open && visible >= endColExclusive) {
      out += "\x1b[27m";
      open = false;
    }
    const cp = char.codePointAt(0);
    const charWidth = cp === undefined ? 1 : codePointWidth(cp);
    out += char;
    visible += charWidth;
    index += char.length;
  }
  if (open) {
    out += "\x1b[27m";
  }
  return out;
}

export function trailingIncompleteEscape(text: string): string {
  const idx = text.lastIndexOf("\x1b");
  if (idx < 0) {
    return "";
  }
  const tail = text.slice(idx);
  if (tail.length <= 1) {
    return "";
  }
  if (tail.startsWith("\x1b[200~")) {
    return tail.includes("\x1b[201~") ? "" : tail;
  }
  if (tail.startsWith("\x1b[")) {
    for (let i = 2; i < tail.length; i += 1) {
      const code = tail.charCodeAt(i);
      if (code >= 0x40 && code <= 0x7e) {
        return "";
      }
    }
    return tail;
  }
  if (tail.startsWith("\x1b]")) {
    const bel = tail.includes("\x07");
    const st = tail.includes("\x1b\\");
    return bel || st ? "" : tail;
  }
  if (tail.startsWith("\x1bO")) {
    return tail.length >= 3 ? "" : tail;
  }
  return "";
}

export function ansiTruncate(text: string, width: number): string {
  let out = "";
  let visible = 0;
  let index = 0;
  while (index < text.length) {
    const char = text[index] ?? "";
    if (char === "\x1b") {
      const next = text[index + 1] ?? "";
      if (next === "[") {
        let end = index + 2;
        while (end < text.length) {
          const code = text.charCodeAt(end);
          end += 1;
          if (code >= 0x40 && code <= 0x7e) {
            break;
          }
        }
        out += text.slice(index, end);
        index = end;
        continue;
      }
      if (next === "]") {
        let end = index + 2;
        while (end < text.length) {
          const code = text.charCodeAt(end);
          if (code === 0x07) {
            end += 1;
            break;
          }
          if (code === 0x1b && (text[end + 1] ?? "") === "\\") {
            end += 2;
            break;
          }
          end += 1;
        }
        out += text.slice(index, end);
        index = end;
        continue;
      }
      out += text.slice(index, index + 2);
      index += 2;
      continue;
    }
    const cp = char.codePointAt(0);
    const charWidth = cp === undefined ? 1 : codePointWidth(cp);
    if (visible + charWidth > width) {
      break;
    }
    out += char;
    visible += charWidth;
    index += char.length;
  }
  return out;
}
