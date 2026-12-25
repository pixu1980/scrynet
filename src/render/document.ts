import type { PageImage } from "../extract/readability.js";
import { placeholderFor } from "./images.js";

export type DocStyle = "heading" | "text" | "code" | "quote" | "list" | "image" | "rule" | "links";

export interface DocLine {
  readonly text: string;
  readonly style: DocStyle;
  readonly image: PageImage | null;
}

/** Number of terminal rows reserved by an image block. */
export const IMAGE_ROWS = 8;

const INLINE_IMAGE = /!\[([^\]]*)\]\(([^)]+)\)/g;

function pushImage(out: DocLine[], image: PageImage): void {
  out.push({ text: placeholderFor(image), style: "image", image });
  for (let i = 1; i < IMAGE_ROWS; i += 1) {
    out.push({ text: "", style: "text", image: null });
  }
}

function pushWrapped(out: DocLine[], text: string, style: DocStyle, width: number): void {
  for (const piece of wrapText(text, width)) {
    out.push({ text: piece, style, image: null });
  }
}

function pushTextOrInlineImages(
  out: DocLine[],
  line: string,
  style: DocStyle,
  width: number,
  byUrl: ReadonlyMap<string, PageImage>,
): void {
  let lastIndex = 0;
  let found = false;
  for (const match of line.matchAll(INLINE_IMAGE)) {
    found = true;
    const start = match.index;
    const before = line.slice(lastIndex, start).trim();
    if (before.length > 0) {
      pushWrapped(out, before, style, width);
    }
    const alt = match[1] ?? "";
    const url = match[2] ?? "";
    pushImage(out, byUrl.get(url) ?? { index: 0, alt, url });
    lastIndex = start + match[0].length;
  }
  if (!found) {
    pushWrapped(out, line, style, width);
    return;
  }
  const after = line.slice(lastIndex).trim();
  if (after.length > 0) {
    pushWrapped(out, after, style, width);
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
export function buildDocument(
  markdown: string,
  width: number,
  images: readonly PageImage[],
): DocLine[] {
  const byUrl = new Map(images.map((image) => [image.url, image]));
  const lines: DocLine[] = [];
  let inCode = false;
  let inLinks = false;
  for (const raw of markdown.split("\n")) {
    const line = raw.replace(/\s+$/, "");
    if (line.startsWith("```")) {
      inCode = !inCode;
      continue;
    }
    if (inCode) {
      lines.push({ text: line, style: "code", image: null });
      continue;
    }
    if (line.trim().length === 0) {
      lines.push({ text: "", style: "text", image: null });
      continue;
    }
    if (line.trim() === "## Links") {
      inLinks = true;
      lines.push({ text: "## Links", style: "heading", image: null });
      continue;
    }
    const imageMatch = /^!\[([^\]]*)\]\(([^)]+)\)$/.exec(line.trim());
    if (imageMatch !== null) {
      const alt = imageMatch[1] ?? "";
      const url = imageMatch[2] ?? "";
      pushImage(lines, byUrl.get(url) ?? { index: 0, alt, url });
      continue;
    }
    const style = styleOf(line, inLinks);
    if (style === "rule") {
      lines.push({ text: line, style, image: null });
      continue;
    }
    pushTextOrInlineImages(lines, line, style, width, byUrl);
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
