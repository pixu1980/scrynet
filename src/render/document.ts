import type { PageImage } from "../extract/readability.js";
import { stripControlCharsPreserveLayout } from "../sanitize.js";
import { placeholderFor } from "./images.js";
import { normalizeMarkdown } from "./normalize.js";
import { applyStarRun } from "./stars.js";
import {
  alignTableBlock,
  isPipeTableLine,
  isTableDividerLine,
  visibleMarkdownWidth,
} from "./table.js";
import { codePointWidth, sliceByWidth, stringWidth } from "./width.js";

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
  readonly linkIndex?: number;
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

function pushImage(out: DocLine[], image: PageImage, rows: number, linkIndex?: number): void {
  out.push({
    text: placeholderFor(image),
    style: "image",
    image,
    ...(linkIndex === undefined ? {} : { linkIndex }),
  });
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
  let rest = word;
  while (rest.length > 0 && stringWidth(rest) > width) {
    const piece = sliceByWidth(rest, width);
    if (piece.length === 0) {
      break;
    }
    parts.push(piece);
    rest = rest.slice(piece.length);
  }
  if (rest.length > 0 || parts.length === 0) {
    parts.push(rest);
  }
  return parts;
}

/** Word-wrap a single line to the terminal width, keeping list hanging indents. */
export function wrapText(text: string, width: number): string[] {
  const limit = Math.max(4, width);
  if (stringWidth(text) <= limit) {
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
      if (stringWidth(candidate) <= limit) {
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

interface InlineChunk {
  readonly text: string;
  readonly strong: boolean;
  readonly em: boolean;
  readonly code: boolean;
  readonly linkOpen: string;
  readonly linkClose: string;
}

interface InlineAtom {
  readonly chunks: readonly InlineChunk[];
  readonly visibleLength: number;
}

function sameStyle(a: InlineChunk, b: InlineChunk): boolean {
  return (
    a.strong === b.strong &&
    a.em === b.em &&
    a.code === b.code &&
    a.linkOpen === b.linkOpen &&
    a.linkClose === b.linkClose
  );
}

function splitInlineWords(body: string): InlineAtom[] {
  const words: InlineAtom[] = [];
  let chunks: InlineChunk[] = [];
  let strong = false;
  let em = false;
  const appendChunk = (text: string, linkOpen: string, linkClose: string, code = false): void => {
    if (text.length === 0) {
      return;
    }
    const last = chunks[chunks.length - 1];
    if (
      last !== undefined &&
      last.strong === strong &&
      last.em === em &&
      last.code === code &&
      last.linkOpen === linkOpen &&
      last.linkClose === linkClose
    ) {
      chunks[chunks.length - 1] = { ...last, text: last.text + text };
      return;
    }
    chunks.push({ text, strong, em, code, linkOpen, linkClose });
  };
  const flushWord = (): void => {
    if (chunks.length > 0) {
      const visibleLength = chunks.reduce((sum, chunk) => sum + stringWidth(chunk.text), 0);
      words.push({ chunks, visibleLength });
      chunks = [];
    }
  };
  const feedVisible = (text: string, linkOpen = "", linkClose = "", code = false): void => {
    let buffer = "";
    const flushBuffer = () => {
      if (buffer.length > 0) {
        appendChunk(buffer, linkOpen, linkClose, code);
        buffer = "";
      }
    };
    for (const char of text) {
      if (/\s/.test(char)) {
        flushBuffer();
        flushWord();
      } else {
        buffer += char;
      }
    }
    flushBuffer();
  };

  let index = 0;
  while (index < body.length) {
    const rest = body.slice(index);
    const reference = /^\[([^\]]+)\]\[(\d+)\]/.exec(rest);
    if (reference !== null) {
      feedVisible(reference[1] ?? "", "[", `][${reference[2]}]`);
      index += reference[0].length;
      continue;
    }
    const inlineLink = /^\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/.exec(rest);
    if (inlineLink !== null) {
      feedVisible(inlineLink[1] ?? "", "[", `](${inlineLink[2]})`);
      index += inlineLink[0].length;
      continue;
    }
    if (rest.startsWith("`")) {
      const closeIndex = rest.indexOf("`", 1);
      if (closeIndex > 0) {
        feedVisible(rest.slice(1, closeIndex), "", "", true);
        index += closeIndex + 1;
        continue;
      }
    }
    if (rest.startsWith("*")) {
      const action = applyStarRun(rest, strong, em);
      strong = action.strong;
      em = action.em;
      if (action.literal.length > 0) {
        feedVisible(action.literal);
      }
      index += action.consumed;
      continue;
    }
    const char = rest[0] ?? "";
    if (/\s/.test(char)) {
      flushWord();
    } else {
      appendChunk(char, "", "");
    }
    index += 1;
  }
  flushWord();
  return words;
}

function serializeInlineChunks(chunks: readonly InlineChunk[]): string {
  let out = "";
  let index = 0;
  while (index < chunks.length) {
    const first = chunks[index];
    if (first === undefined) {
      break;
    }
    let text = "";
    let next = index;
    while (next < chunks.length) {
      const candidate = chunks[next];
      if (candidate === undefined || !sameStyle(candidate, first)) {
        break;
      }
      text += candidate.text;
      next += 1;
    }
    const open = `${first.strong ? "**" : ""}${first.em ? "*" : ""}${first.code ? "`" : ""}${first.linkOpen}`;
    const close = `${first.linkClose}${first.code ? "`" : ""}${first.em ? "*" : ""}${first.strong ? "**" : ""}`;
    out += `${open}${text}${close}`;
    index = next;
  }
  return out;
}

function blankChunk(text: string): InlineChunk {
  return { text, strong: false, em: false, code: false, linkOpen: "", linkClose: "" };
}

/**
 * Inline-aware markdown wrap: wraps on visible text width (markers do not
 * count) and re-emits balanced markers (`**`, `*`, backticks, link refs) on
 * every line, including nested emphasis, so links and styles survive wrapping
 * without leaking syntax.
 */
function wrapInline(text: string, width: number): string[] {
  const limit = Math.max(4, width);
  const listMatch = /^(\s*(?:[-*+] |\d+\. ))/.exec(text);
  const leading = /^(\s*)/.exec(text)?.[1] ?? "";
  const firstPrefix = listMatch === null ? leading : (listMatch[1] ?? "");
  const continuePrefix = listMatch === null ? leading : " ".repeat(firstPrefix.length);
  const body = text.slice(firstPrefix.length);
  const words = splitInlineWords(body);
  if (words.length === 0) {
    return [text.trimEnd()];
  }
  const lines: string[] = [];
  let lineChunks: InlineChunk[] = [];
  let lineLength = 0;
  const capacity = () =>
    Math.max(1, limit - stringWidth(lines.length === 0 ? firstPrefix : continuePrefix));
  const hasWord = () => lineChunks.length > 0;
  const pushLine = () => {
    const prefix = lines.length === 0 ? firstPrefix : continuePrefix;
    lines.push(`${prefix}${serializeInlineChunks(lineChunks)}`);
    lineChunks = [];
    lineLength = 0;
  };
  const appendSpace = (nextFirst: InlineChunk | undefined): void => {
    const previous = lineChunks[lineChunks.length - 1];
    const space =
      previous !== undefined && nextFirst !== undefined && sameStyle(previous, nextFirst)
        ? { ...nextFirst, text: " " }
        : blankChunk(" ");
    lineChunks.push(space);
    lineLength += 1;
  };
  for (const word of words) {
    const cap = capacity();
    if (hasWord() && lineLength + 1 + word.visibleLength <= cap) {
      appendSpace(word.chunks[0]);
      lineChunks.push(...word.chunks);
      lineLength += word.visibleLength;
      continue;
    }
    if (hasWord()) {
      pushLine();
    }
    const freshCap = capacity();
    if (word.visibleLength <= freshCap) {
      lineChunks = [...word.chunks];
      lineLength = word.visibleLength;
      continue;
    }
    let chunkIndex = 0;
    let offset = 0;
    while (chunkIndex < word.chunks.length) {
      const capNow = capacity();
      const remainingCap = Math.max(1, capNow - lineLength);
      let taken = 0;
      while (taken < remainingCap && chunkIndex < word.chunks.length) {
        const chunk = word.chunks[chunkIndex];
        if (chunk === undefined) {
          break;
        }
        const remaining = chunk.text.slice(offset);
        let piece = "";
        let pieceWidth = 0;
        for (const char of remaining) {
          const cp = char.codePointAt(0);
          const charWidth = cp === undefined ? 1 : codePointWidth(cp);
          if (taken + pieceWidth + charWidth > remainingCap) {
            break;
          }
          piece += char;
          pieceWidth += charWidth;
        }
        if (piece.length > 0) {
          lineChunks.push({ ...chunk, text: piece });
          taken += pieceWidth;
          lineLength += pieceWidth;
          offset += piece.length;
        } else if (taken === 0) {
          const char = Array.from(remaining)[0] ?? "";
          if (char.length > 0) {
            lineChunks.push({ ...chunk, text: char });
            offset += char.length;
            lineLength += stringWidth(char);
          }
        }
        if (offset >= chunk.text.length) {
          chunkIndex += 1;
          offset = 0;
        }
      }
      if (chunkIndex < word.chunks.length) {
        pushLine();
      }
    }
  }
  if (hasWord()) {
    pushLine();
  }
  return lines.length > 0 ? lines : [text.trimEnd()];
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
  if (/^\s*([-*+] |\d+\. )/.test(line)) {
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
  const flushSide = (): void => {
    const current = sideState.current;
    if (current === null) {
      return;
    }
    for (let index = 0; index < current.remaining; index += 1) {
      lines.push({ text: "", style: "text", image: null });
    }
    sideState.current = null;
  };

  const emitPlain = (text: string, style: DocStyle): void => {
    for (const piece of wrapInline(text, width)) {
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
    const pieces = wrapInline(sideText, narrow);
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

  const emitImage = (image: PageImage, linkIndex?: number): void => {
    flushSide();
    const box = boxes?.get(image.url);
    const linkField = linkIndex === undefined ? {} : { linkIndex };
    if (box !== undefined && box.rows <= 0) {
      lines.push({ text: placeholderFor(image), style: "image", image, ...linkField });
      return;
    }
    if (box !== undefined && box.cols <= 0) {
      lines.push({ text: placeholderFor(image), style: "image", image, ...linkField });
      for (let i = 1; i < box.rows; i += 1) {
        lines.push({ text: "", style: "text", image: null });
      }
      return;
    }
    if (box !== undefined) {
      const sideImage: SideImage = { image, cols: box.cols, rows: box.rows };
      lines.push({ text: "", style: "image", image, sideImage, ...linkField });
      const remaining = Math.max(0, box.rows - 1);
      sideState.current = remaining > 0 ? { cols: box.cols, remaining } : null;
      return;
    }
    pushImage(lines, image, rowsOpt, linkIndex);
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

  const expandTabs = (text: string): string => text.replace(/\t/g, "    ");
  const markdownLines = normalizeMarkdown(markdown).split("\n");
  for (let lineIndex = 0; lineIndex < markdownLines.length; lineIndex += 1) {
    const raw = markdownLines[lineIndex] ?? "";
    if (inCode) {
      if (raw.trim().startsWith("```")) {
        inCode = false;
        continue;
      }
      flushSide();
      lines.push({
        text: expandTabs(stripControlCharsPreserveLayout(raw)),
        style: "code",
        image: null,
      });
      continue;
    }
    const line = raw.replace(/\s+$/, "");
    if (line.startsWith("```")) {
      flushSide();
      inCode = true;
      continue;
    }
    if (isPipeTableLine(raw)) {
      const block: string[] = [];
      while (lineIndex < markdownLines.length) {
        const candidate = markdownLines[lineIndex] ?? "";
        if (isPipeTableLine(candidate) || (block.length > 0 && isTableDividerLine(candidate))) {
          block.push(candidate);
          lineIndex += 1;
          continue;
        }
        break;
      }
      lineIndex -= 1;
      flushSide();
      const aligned = alignTableBlock(block, { widthOf: visibleMarkdownWidth });
      for (const row of aligned) {
        lines.push({ text: row.text, style: "text", image: null });
      }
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
    const linkedImage = /^\[?!\[([^\]]*)\]\(([^)]+)\)\]?(?:\[(\d+)\])?$/.exec(line.trim());
    if (linkedImage !== null) {
      const alt = linkedImage[1] ?? "";
      const url = linkedImage[2] ?? "";
      const linkIndex = linkedImage[3] === undefined ? undefined : Number(linkedImage[3]);
      emitImage(byUrl.get(url) ?? { index: 0, alt, url }, linkIndex);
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
      flushSide();
      lines.push({ text: line, style, image: null });
      continue;
    }
    emitInlineLine(line, style);
  }
  flushSide();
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
