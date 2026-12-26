import type { PageImage } from "../extract/readability.js";
import { placeholderFor } from "./images.js";

export type DocStyle = "heading" | "text" | "code" | "quote" | "list" | "image" | "rule" | "links";

export interface SideImage {
  readonly image: PageImage;
  readonly cols: number;
  readonly rows: number;
}

export interface DocLine {
  readonly text: string;
  readonly style: DocStyle;
  readonly image: PageImage | null;
  readonly sideImage?: SideImage;
}

export interface ImageBox {
  readonly cols: number;
  readonly rows: number;
}

/** Number of terminal rows reserved by an image block. */
export const IMAGE_ROWS = 8;

const NOISE_PATTERNS: readonly RegExp[] = [
  /^member-only story$/i,
  /^\d+\s+min read\b/i,
  /^--$/,
  /^read this story for free\b/i,
  /^press enter or click to view image in full size$/i,
  /^open in app$/i,
  /^follow$/i,
  /^sign in$/i,
  /^sign up$/i,
  /^share$/i,
  /^listen$/i,
  /^popular this month$/i,
  /^powered by memberships$/i,
  /^join today$/i,
];

function isNoiseLine(line: string): boolean {
  const trimmed = line.trim();
  return NOISE_PATTERNS.some((pattern) => pattern.test(trimmed));
}

const INLINE_IMAGE = /!\[([^\]]*)\]\(([^)]+)\)/g;

function pushImage(out: DocLine[], image: PageImage, rows: number): void {
  out.push({ text: placeholderFor(image), style: "image", image });
  for (let i = 1; i < rows; i += 1) {
    out.push({ text: "", style: "text", image: null });
  }
}

const HIGHLIGHT_OPEN = "\x1b[7m";
const HIGHLIGHT_CLOSE = "\x1b[27m";
const ACTIVE_OPEN = "\x1b[1;7m";
const ACTIVE_CLOSE = "\x1b[0m";

function splitLong(word: string, width: number): string[] {
  const parts: string[] = [];
  for (let i = 0; i < word.length; i += width) {
    parts.push(word.slice(i, i + width));
  }
  return parts.length > 0 ? parts : [""];
}

/** Word-wrap a single line to the terminal width, keeping list hanging indents. */
export function wrapText(text: string, width: number): string[] {
  const limit = Math.max(4, width);
  if (text.length <= limit) {
    return [text];
  }
  const listMatch = /^(\s*(?:[-*+] |\d+\. ))/.exec(text);
  const leading = /^(\s*)/.exec(text)?.[1] ?? "";
  const firstPrefix = listMatch ? listMatch[1] : leading;
  const hanging = firstPrefix?.length ?? 0;
  const continuation = listMatch ? " ".repeat(hanging) : leading;
  const content = firstPrefix && firstPrefix.length > 0 ? text.slice(firstPrefix.length) : text;
  const words = content.split(/\s+/).filter((word) => word.length > 0);
  if (words.length === 0) {
    return [text.trimEnd()];
  }
  const lines: string[] = [];
  let line = firstPrefix ?? "";
  let hasWord = false;
  const pieceWidth = Math.max(1, limit - continuation.length);
  for (const word of words) {
    for (const piece of splitLong(word, pieceWidth)) {
      const candidate = hasWord ? `${line} ${piece}` : `${line}${piece}`;
      if (candidate.length <= limit) {
        line = candidate;
      } else {
        if (hasWord) {
          lines.push(line);
        }
        line = `${continuation}${piece}`;
      }
      hasWord = true;
    }
  }
  if (hasWord) {
    lines.push(line);
  }
  return lines;
}

interface InlineState {
  strong: boolean;
  em: boolean;
  code: boolean;
}

function scanInlineState(text: string, start: InlineState): InlineState {
  const state = { ...start };
  let index = 0;
  while (index < text.length) {
    const char = text[index] ?? "";
    if (state.code) {
      if (char === "`") {
        state.code = false;
      }
      index += 1;
      continue;
    }
    if (char === "`") {
      state.code = true;
      index += 1;
      continue;
    }
    if (char === "*") {
      if ((text[index + 1] ?? "") === "*") {
        state.strong = !state.strong;
        index += 2;
        continue;
      }
      state.em = !state.em;
      index += 1;
      continue;
    }
    index += 1;
  }
  return state;
}

function inlineOpens(state: InlineState): string {
  if (state.code) {
    return "`";
  }
  let out = "";
  if (state.strong) {
    out += "**";
  }
  if (state.em) {
    out += "*";
  }
  return out;
}

function inlineCloses(state: InlineState): string {
  if (state.code) {
    return "`";
  }
  let out = "";
  if (state.em) {
    out += "*";
  }
  if (state.strong) {
    out += "**";
  }
  return out;
}

/**
 * Word-wrap markdown while keeping emphasis markers (`*`, `**`, backticks)
 * balanced on every wrapped line: each line closes carried spans and reopens
 * them on the next one, so the renderer styles them instead of leaking markers.
 */
function wrapWithEmphasis(text: string, width: number): string[] {
  const pieces = wrapText(text, width);
  if (pieces.length <= 1) {
    return pieces;
  }
  const out: string[] = [];
  let carried: InlineState = { strong: false, em: false, code: false };
  for (const piece of pieces) {
    const open = inlineOpens(carried);
    const end = scanInlineState(piece, carried);
    out.push(`${open}${piece}${inlineCloses(end)}`);
    carried = end;
  }
  return out;
}

function styleOf(line: string, inLinks: boolean): DocStyle {
  if (/^#{1,6} /.test(line)) {
    return "heading";
  }
  if (inLinks && /^\[\d+\] /.test(line)) {
    return "links";
  }
  if (line === "---" || line === "***") {
    return "rule";
  }
  if (line.startsWith("> ")) {
    return "quote";
  }
  if (/^([-*+] |\d+\. )/.test(line)) {
    return "list";
  }
  if (/^!\[[^\]]*\]\([^)]+\)$/.test(line)) {
    return "image";
  }
  return "text";
}

/** Turn clean markdown into wrapped, styled document lines for the viewport. */
export interface BuildDocumentOptions {
  readonly imageRows?: number;
  readonly imageBoxes?: ReadonlyMap<string, ImageBox>;
}

export function buildDocument(
  markdown: string,
  width: number,
  images: readonly PageImage[],
  options: BuildDocumentOptions = {},
): DocLine[] {
  const byUrl = new Map(images.map((image) => [image.url, image]));
  const rowsOpt = Math.max(0, options.imageRows ?? IMAGE_ROWS);
  const boxes = options.imageBoxes;
  const lines: DocLine[] = [];
  let inCode = false;
  const sideState: { current: { cols: number; remaining: number } | null } = { current: null };

  const emitPlain = (text: string, style: DocStyle): void => {
    for (const piece of wrapWithEmphasis(text, width)) {
      lines.push({ text: piece, style, image: null });
    }
  };

  const emitText = (text: string, style: DocStyle): void => {
    const current = sideState.current;
    if (current === null) {
      emitPlain(text, style);
      return;
    }
    const narrow = Math.max(10, width - current.cols - 2);
    const prefix = " ".repeat(current.cols + 2);
    const sideText = style === "heading" ? text.replace(/^#{1,6}\s+/, "") : text;
    const pieces = wrapWithEmphasis(sideText, narrow);
    const take = Math.min(current.remaining, pieces.length);
    for (let i = 0; i < take; i += 1) {
      lines.push({ text: `${prefix}${pieces[i] ?? ""}`, style, image: null });
      current.remaining -= 1;
    }
    if (pieces.length > take) {
      emitPlain(pieces.slice(take).join(" "), style);
      sideState.current = null;
    } else if (current.remaining <= 0) {
      sideState.current = null;
    }
  };

  const emitImage = (image: PageImage): void => {
    sideState.current = null;
    const box = boxes?.get(image.url);
    if (box !== undefined && box.rows <= 0) {
      lines.push({ text: placeholderFor(image), style: "image", image });
      return;
    }
    if (box !== undefined) {
      const sideImage: SideImage = { image, cols: box.cols, rows: box.rows };
      lines.push({ text: "", style: "image", image, sideImage });
      const remaining = Math.max(0, box.rows - 1);
      sideState.current = remaining > 0 ? { cols: box.cols, remaining } : null;
      return;
    }
    pushImage(lines, image, rowsOpt);
  };

  const cleanFragment = (fragment: string): string => {
    const trimmed = fragment.trim();
    if (trimmed.length === 0 || /^[[\]()#\s]+$/.test(trimmed)) {
      return "";
    }
    return trimmed;
  };

  const emitInlineLine = (line: string, style: DocStyle): void => {
    let lastIndex = 0;
    let found = false;
    for (const match of line.matchAll(INLINE_IMAGE)) {
      found = true;
      const startIndex = match.index;
      const before = cleanFragment(line.slice(lastIndex, startIndex));
      if (before.length > 0) {
        emitText(before, style);
      }
      const alt = match[1] ?? "";
      const url = match[2] ?? "";
      emitImage(byUrl.get(url) ?? { index: 0, alt, url });
      lastIndex = startIndex + match[0].length;
    }
    if (!found) {
      emitText(line, style);
      return;
    }
    const after = cleanFragment(line.slice(lastIndex));
    if (after.length > 0) {
      emitText(after, style);
    }
  };

  for (const raw of markdown.split("\n")) {
    const line = raw.replace(/\s+$/, "");
    if (inCode) {
      if (line.startsWith("```")) {
        inCode = false;
        continue;
      }
      sideState.current = null;
      lines.push({ text: line, style: "code", image: null });
      continue;
    }
    if (line.startsWith("```")) {
      inCode = true;
      continue;
    }
    if (line.trim() === "## Links") {
      break;
    }
    if (line.trim().length === 0) {
      if (sideState.current === null) {
        lines.push({ text: "", style: "text", image: null });
      }
      continue;
    }
    if (isNoiseLine(line)) {
      continue;
    }
    const linkedImage = /^\[?!\[([^\]]*)\]\(([^)]+)\)\]?(?:\[\d+\])?$/.exec(line.trim());
    if (linkedImage !== null) {
      const alt = linkedImage[1] ?? "";
      const url = linkedImage[2] ?? "";
      emitImage(byUrl.get(url) ?? { index: 0, alt, url });
      continue;
    }
    const imageMatch = /^!\[([^\]]*)\]\(([^)]+)\)$/.exec(line.trim());
    if (imageMatch !== null) {
      const alt = imageMatch[1] ?? "";
      const url = imageMatch[2] ?? "";
      emitImage(byUrl.get(url) ?? { index: 0, alt, url });
      continue;
    }
    const style = styleOf(line, false);
    if (style === "rule") {
      sideState.current = null;
      lines.push({ text: line, style, image: null });
      continue;
    }
    emitInlineLine(line, style);
  }
  const leftover = sideState.current as { cols: number; remaining: number } | null;
  if (leftover !== null) {
    for (let i = 0; i < leftover.remaining; i += 1) {
      lines.push({ text: "", style: "text", image: null });
    }
  }
  return lines;
}

/** Line indexes containing the query, case-insensitive. */
export function findMatches(lines: readonly DocLine[], query: string): number[] {
  const needle = query.trim().toLowerCase();
  if (needle.length === 0) {
    return [];
  }
  const hits: number[] = [];
  lines.forEach((line, index) => {
    if (line.text.toLowerCase().includes(needle)) {
      hits.push(index);
    }
  });
  return hits;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Wrap every occurrence of the query in terminal highlight codes. */
export function highlight(text: string, query: string, active: boolean): string {
  const needle = query.trim();
  if (needle.length === 0) {
    return text;
  }
  const pattern = new RegExp(escapeRegExp(needle), "gi");
  return text.replace(pattern, (match) =>
    active
      ? `${ACTIVE_OPEN}${match}${ACTIVE_CLOSE}`
      : `${HIGHLIGHT_OPEN}${match}${HIGHLIGHT_CLOSE}`,
  );
}
