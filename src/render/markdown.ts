import { parseHTML } from "linkedom";
import type { ExtractedPage } from "../extract/readability.js";
import { stripControlChars, stripControlCharsPreserveLayout } from "../sanitize.js";
import { normalizeMarkdown } from "./normalize.js";
import { alignPipeTable } from "./table.js";

const HEADING_TAGS: Record<string, number> = { H1: 1, H2: 2, H3: 3, H4: 4, H5: 5, H6: 6 };
const CONTAINER_TAGS = new Set([
  "BODY",
  "DIV",
  "SECTION",
  "ARTICLE",
  "MAIN",
  "HEADER",
  "FOOTER",
  "FIGURE",
]);

function collapse(text: string): string {
  return stripControlChars(text).replace(/\s+/g, " ").trim();
}

function isEvidenzaBadge(element: Element): boolean {
  const marker =
    `${element.getAttribute("class") ?? ""} ${element.getAttribute("id") ?? ""}`.toLowerCase();
  return /(^|[-_ ])label-evidenza($|[-_ ])/.test(marker);
}

function textExcludingBadges(element: Element): string {
  if (isEvidenzaBadge(element)) {
    return "";
  }
  const tag = element.tagName.toUpperCase();
  if (tag === "SCRIPT" || tag === "STYLE" || tag === "IMG" || tag === "SVG") {
    return "";
  }
  let out = "";
  for (const child of Array.from(element.childNodes)) {
    if (child.nodeType === 3) {
      out += child.textContent ?? "";
    } else if (child.nodeType === 1) {
      out += textExcludingBadges(child as Element);
    }
  }
  return out;
}

function sectionHeaderTitle(element: Element): string | null {
  if (element.tagName.toUpperCase() !== "HEADER") {
    return null;
  }
  if (element.querySelector("h1,h2,h3,h4,h5,h6,a[href],img") !== null) {
    return null;
  }
  const channel = element.querySelector(".title-channel");
  if (channel !== null) {
    const title = collapse(channel.textContent ?? "");
    if (title.length > 0) {
      return title;
    }
  }
  const texts = Array.from(element.children)
    .map((child) => collapse(child.textContent ?? ""))
    .filter((text) => text.length > 0);
  return texts.length === 2 ? (texts[1] ?? null) : null;
}

function cardTitleLink(element: Element, linkIndex: Map<string, number>): string | null {
  if (element.tagName.toUpperCase() !== "ARTICLE") {
    return null;
  }
  let titleAnchor: Element | null = null;
  for (const selector of [
    "h1 a[href]",
    "h2 a[href]",
    "h3 a[href]",
    "h4 a[href]",
    "h5 a[href]",
    "h6 a[href]",
    ".title a[href]",
    "header a[href]",
  ]) {
    const found = element.querySelector(selector);
    if (found !== null) {
      titleAnchor = found;
      break;
    }
  }
  if (titleAnchor === null) {
    const anchors = Array.from(element.querySelectorAll("a[href]")).filter(
      (anchor) => collapse(anchor.textContent ?? "").length > 0,
    );
    if (anchors.length === 1) {
      titleAnchor = anchors[0] ?? null;
    }
  }
  if (titleAnchor === null) {
    return null;
  }
  const titleText = collapse(titleAnchor.textContent ?? "");
  if (titleText.length === 0) {
    return null;
  }
  const fullText = collapse(textExcludingBadges(element));
  if (fullText !== titleText) {
    return null;
  }
  const link = inline(titleAnchor, linkIndex).trim();
  return link.length > 0 ? link : null;
}

function inline(node: Node, linkIndex: Map<string, number>): string {
  if (node.nodeType === 3) {
    return stripControlChars(node.textContent ?? "").replace(/\s+/g, " ");
  }
  if (node.nodeType !== 1) {
    return "";
  }
  const element = node as Element;
  const tag = element.tagName.toUpperCase();
  if (isEvidenzaBadge(element)) {
    return "";
  }
  const children = () =>
    Array.from(element.childNodes)
      .map((child) => inline(child, linkIndex))
      .join("");

  if (tag === "A") {
    const inner = children().trim();
    const visibleOnly = inner.replace(/!\[[^\]]*\]\([^)]+\)/g, "").trim();
    if (inner.includes("![") && visibleOnly.length === 0) {
      const altMatch = /!\[([^\]]*)\]/.exec(inner);
      const alt = altMatch?.[1] ?? "";
      // Image-only anchors with headline-length alt text are thumbnails of a
      // link that follows as text: drop them instead of duplicating the title.
      if (alt.length > 60) {
        return "";
      }
      const href = element.getAttribute("href") ?? "";
      const index = linkIndex.get(href);
      if (index !== undefined) {
        return `[${inner}][${index}]`;
      }
      if (/^https?:\/\//i.test(href)) {
        return `[${inner}](${href})`;
      }
      return inner;
    }
    const text = visibleOnly.length > 0 ? visibleOnly : inner || (element.textContent ?? "").trim();
    if (text.length === 0) {
      return "";
    }
    const href = element.getAttribute("href") ?? "";
    const index = linkIndex.get(href);
    if (index !== undefined) {
      return `[${text}][${index}]`;
    }
    if (/^https?:\/\//i.test(href)) {
      return `[${text}](${href})`;
    }
    // Fragment/relative/mailto anchors: keep the visible text, never raw markdown.
    return text;
  }
  if (tag === "STRONG" || tag === "B") {
    return `**${children().trim()}**`;
  }
  if (tag === "EM" || tag === "I") {
    return `*${children().trim()}*`;
  }
  if (tag === "CODE") {
    return `\`${stripControlChars(element.textContent ?? "")}\``;
  }
  if (tag === "BR") {
    return "\n";
  }
  if (tag === "TIME") {
    const raw = collapse(element.textContent ?? "");
    const cleaned = raw.replace(
      /^(?:article|published|posted|updated|last updated)\s+(?:on\s+)?/i,
      "",
    );
    return cleaned.length > 0 ? cleaned : raw;
  }
  if (tag === "IMG") {
    const alt = collapse(element.getAttribute("alt") ?? "");
    const src = element.getAttribute("src") ?? "";
    if (alt.length === 0 || src.length === 0 || /\.svg(?:[?#]|$)/i.test(src)) {
      return "";
    }
    return `![${alt}](${src})`;
  }
  return children();
}

function isMetadataElement(element: Element | null): boolean {
  if (element === null) {
    return false;
  }
  const tag = element.tagName.toUpperCase();
  if (tag === "TIME" || tag === "SPAN") {
    return true;
  }
  const marker = `${element.getAttribute("class") ?? ""} ${element.getAttribute("itemprop") ?? ""}`;
  return /\b(data|categoria|category|date|meta|tag|author|byline)\b/i.test(marker);
}

function listItem(node: Node, marker: string, linkIndex: Map<string, number>, depth: number) {
  const element = node as Element;
  const entries: Array<{ readonly text: string; readonly kind: "own" | "nested" }> = [];
  let inlineText = "";
  let previousWasElement = false;
  let previousWasMetadata = false;
  let previousRaw = "";

  const flushInline = () => {
    const trimmed = inlineText.trim();
    if (trimmed.length > 0) {
      entries.push({ text: trimmed, kind: "own" });
    }
    inlineText = "";
    previousWasElement = false;
    previousWasMetadata = false;
    previousRaw = "";
  };

  for (const child of Array.from(element.childNodes)) {
    const childElement = child.nodeType === 1 ? (child as Element) : null;
    const childTag = childElement === null ? "" : childElement.tagName.toUpperCase();
    if (childElement !== null && ["UL", "OL"].includes(childTag)) {
      flushInline();
      entries.push({ text: block(child, linkIndex, depth + 1), kind: "nested" });
      continue;
    }
    if (
      childElement !== null &&
      ["P", "DIV", "PRE", "BLOCKQUOTE", "TABLE", "FIGURE"].includes(childTag)
    ) {
      flushInline();
      const text = block(child, linkIndex, depth).trim();
      if (text.length > 0) {
        entries.push({ text, kind: "own" });
      }
      continue;
    }
    const raw = inline(child, linkIndex).replace(/\s+/g, " ");
    const text = raw.trim();
    if (text.length === 0) {
      continue;
    }
    const isElement = childElement !== null;
    const isMetadata = isMetadataElement(childElement);
    if (inlineText.length === 0) {
      inlineText = text;
    } else if (isElement && previousWasElement && (isMetadata || previousWasMetadata)) {
      inlineText = `${inlineText} · ${text}`;
    } else if (previousRaw.endsWith(" ") || raw.startsWith(" ")) {
      inlineText = `${inlineText} ${text}`;
    } else {
      inlineText += text;
    }
    previousWasElement = isElement;
    previousWasMetadata = isMetadata;
    previousRaw = raw;
  }
  flushInline();

  const indent = "  ".repeat(depth);
  const continuation = " ".repeat(marker.length);
  const outLines: string[] = [];
  let firstUsed = false;
  for (const entry of entries) {
    if (entry.kind === "nested") {
      for (const line of entry.text.split("\n")) {
        outLines.push(line);
      }
      continue;
    }
    for (const line of entry.text.split("\n")) {
      if (!firstUsed) {
        outLines.push(`${indent}${marker}${line}`);
        firstUsed = true;
      } else {
        outLines.push(`${indent}${continuation}${line}`);
      }
    }
  }
  return outLines.join("\n");
}

function listBlock(element: Element, linkIndex: Map<string, number>, depth: number): string {
  const ordered = element.tagName.toUpperCase() === "OL";
  const items = Array.from(element.children).filter(
    (child) => child.tagName.toUpperCase() === "LI",
  );
  return items
    .map((item, position) => listItem(item, ordered ? `${position + 1}. ` : "- ", linkIndex, depth))
    .join("\n");
}

function tableBlock(element: Element, linkIndex: Map<string, number>): string {
  const rowElements = Array.from(element.querySelectorAll("tr"));
  const rows = rowElements.map((row) =>
    Array.from(row.children).map((cell) =>
      inline(cell, linkIndex)
        .replace(/\s*\n\s*/g, " ")
        .trim(),
    ),
  );
  const aligned = alignPipeTable(rows, { widthOf: (cell) => cell.length });
  const headerIndex = rowElements.findIndex(
    (row) =>
      row.closest("thead") !== null ||
      row.querySelector("th") !== null ||
      Array.from(row.children).some((cell) => cell.tagName.toUpperCase() === "TH"),
  );
  if (headerIndex < 0 || aligned[headerIndex] === undefined) {
    return aligned.join("\n");
  }
  const output = [...aligned];
  output.splice(headerIndex + 1, 0, "-".repeat((aligned[headerIndex] ?? "").length));
  return output.join("\n");
}

function block(node: Node, linkIndex: Map<string, number>, depth: number): string {
  if (node.nodeType === 3) {
    return collapse(node.textContent ?? "");
  }
  if (node.nodeType !== 1) {
    return "";
  }
  const element = node as Element;
  const tag = element.tagName.toUpperCase();
  if (isEvidenzaBadge(element)) {
    return "";
  }
  const sectionTitle = sectionHeaderTitle(element);
  if (sectionTitle !== null) {
    return `## ${sectionTitle}`;
  }
  const heading = HEADING_TAGS[tag];
  if (heading !== undefined) {
    return `${"#".repeat(heading)} ${inline(element, linkIndex).trim()}`;
  }
  if (tag === "P") {
    return inline(element, linkIndex).trim();
  }
  if (tag === "HR") {
    return "---";
  }
  if (tag === "PRE") {
    const code = stripControlCharsPreserveLayout(element.textContent ?? "")
      .replace(/\r\n?/g, "\n")
      .replace(/\n+$/, "");
    return `\`\`\`\n${code}\n\`\`\``;
  }
  if (tag === "BLOCKQUOTE") {
    const inner = blocks(element, linkIndex, depth);
    return inner
      .split("\n")
      .map((line) => `> ${line}`)
      .join("\n");
  }
  if (tag === "UL" || tag === "OL") {
    return listBlock(element, linkIndex, depth);
  }
  if (tag === "TABLE") {
    return tableBlock(element, linkIndex);
  }
  if (CONTAINER_TAGS.has(tag)) {
    return blocks(element, linkIndex, depth);
  }
  return inline(element, linkIndex);
}

function blocks(parent: Node, linkIndex: Map<string, number>, depth: number): string {
  const parts: string[] = [];
  let cards: string[] = [];
  const flushCards = (): void => {
    if (cards.length === 0) {
      return;
    }
    parts.push(cards.map((card) => `- ${card}`).join("\n"));
    cards = [];
  };
  for (const child of Array.from(parent.childNodes)) {
    if (child.nodeType !== 1 && child.nodeType !== 3) {
      continue;
    }
    if (child.nodeType === 3 && (child.textContent ?? "").trim().length === 0) {
      continue;
    }
    if (child.nodeType === 1) {
      const card = cardTitleLink(child as Element, linkIndex);
      if (card !== null) {
        cards.push(card);
        continue;
      }
    }
    flushCards();
    const part = block(child, linkIndex, depth);
    if (part.trim().length > 0) {
      parts.push(part);
    }
  }
  flushCards();
  let out = "";
  for (const part of parts) {
    if (out.length === 0) {
      out = part;
      continue;
    }
    const previousLine = out.slice(out.lastIndexOf("\n") + 1);
    const nextLine = part.slice(0, part.indexOf("\n") === -1 ? undefined : part.indexOf("\n"));
    const bothBullets = previousLine.startsWith("- ") && nextLine.startsWith("- ");
    out += `${bothBullets ? "\n" : "\n\n"}${part}`;
  }
  return out;
}

/** Convert an extracted page into clean markdown with numbered link references. */
export function articleToMarkdown(page: ExtractedPage): string {
  const linkIndex = new Map(page.links.map((link) => [link.url, link.index]));
  const { document } = parseHTML(`<html><body>${page.html}</body></html>`);
  const body = document.body;
  let content = body === null ? "" : blocks(body, linkIndex, 0);
  const title = collapse(page.title);
  if (title.length > 0 && content.length > 0) {
    const lines = content.split("\n");
    const headingMatch = /^#{1,6} (.*)$/.exec(lines[0] ?? "");
    if (
      headingMatch !== null &&
      collapse(headingMatch[1] ?? "").toLowerCase() === title.toLowerCase()
    ) {
      lines.shift();
      while (lines[0] !== undefined && lines[0].trim() === "") {
        lines.shift();
      }
      content = lines.join("\n");
    }
  }
  const parts: string[] = [];
  if (title.length > 0) {
    parts.push(`# ${title}`);
  }
  if (content.length > 0) {
    parts.push(content);
  }
  if (page.links.length > 0) {
    const references = page.links.map((link) => `[${link.index}] ${link.url}`).join("\n");
    parts.push(`## Links\n${references}`);
  }
  return normalizeMarkdown(parts.join("\n\n"));
}
