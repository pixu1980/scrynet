import { Readability } from "@mozilla/readability";
import { parseHTML } from "linkedom";
import { resolveLink } from "../fetch/url.js";
import { stripControlChars } from "../sanitize.js";
import { pruneBoilerplate, stripElements } from "./strip.js";

export interface PageLink {
  readonly index: number;
  readonly text: string;
  readonly url: string;
}

export interface PageImage {
  readonly index: number;
  readonly alt: string;
  readonly url: string;
}

export interface ExtractedPage {
  readonly title: string;
  readonly html: string;
  readonly text: string;
  readonly links: readonly PageLink[];
  readonly images: readonly PageImage[];
}

function parseDocument(html: string): Document {
  return parseHTML(html).document as unknown as Document;
}

function safeDocumentTitle(document: Document): string {
  if (document.documentElement === null) {
    return "";
  }
  return stripControlChars((document.title ?? "").trim());
}

function firstHeading(document: Document): string {
  const heading = document.querySelector("h1, h2");
  return stripControlChars((heading?.textContent ?? "").replace(/\s+/g, " ").trim());
}

function collectLinks(document: Document, pageUrl: string): PageLink[] {
  const links: PageLink[] = [];
  const seen = new Map<string, number>();
  for (const anchor of Array.from(document.querySelectorAll("a[href]"))) {
    const href = anchor.getAttribute("href");
    if (href === null) {
      continue;
    }
    const url = resolveLink(pageUrl, href);
    if (url === null) {
      continue;
    }
    const existing = seen.get(url);
    if (existing !== undefined) {
      continue;
    }
    const index = links.length + 1;
    seen.set(url, index);
    const text = stripControlChars((anchor.textContent ?? "").replace(/\s+/g, " ").trim());
    links.push({
      index,
      text: text.length > 0 ? text : stripControlChars(url),
      url: stripControlChars(url),
    });
  }
  return links;
}

function collectImages(document: Document, pageUrl: string): PageImage[] {
  const images: PageImage[] = [];
  const seen = new Set<string>();
  for (const image of Array.from(document.querySelectorAll("img"))) {
    const src = image.getAttribute("src") ?? image.getAttribute("data-src");
    if (src === null) {
      continue;
    }
    const url = resolveLink(pageUrl, src);
    if (url === null || seen.has(url)) {
      continue;
    }
    seen.add(url);
    const alt = stripControlChars((image.getAttribute("alt") ?? "").replace(/\s+/g, " ").trim());
    images.push({ index: images.length + 1, alt, url: stripControlChars(url) });
  }
  return images;
}

/** Extract the readable main content and its links/images from an HTML page. */
function absolutizeUrls(document: Document, pageUrl: string): void {
  for (const anchor of Array.from(document.querySelectorAll("a[href]"))) {
    const href = anchor.getAttribute("href");
    if (href === null) {
      continue;
    }
    const resolved = resolveLink(pageUrl, href);
    if (resolved !== null) {
      anchor.setAttribute("href", resolved);
    }
  }
  for (const image of Array.from(document.querySelectorAll("img"))) {
    const src = image.getAttribute("src") ?? image.getAttribute("data-src");
    if (src === null) {
      continue;
    }
    const resolved = resolveLink(pageUrl, src);
    if (resolved !== null) {
      image.setAttribute("src", resolved);
    }
  }
}

export function extractPage(
  html: string,
  pageUrl: string,
  selectors: readonly string[],
): ExtractedPage {
  if (html.trim().length === 0) {
    return { title: pageUrl, html: "", text: "", links: [], images: [] };
  }
  const document = parseDocument(html);
  const documentTitle = safeDocumentTitle(document);
  pruneBoilerplate(document);
  stripElements(document, selectors);

  const prunedRootText = (document.documentElement?.textContent ?? "").replace(/\s+/g, " ").trim();
  const prunedLength = prunedRootText.length;
  const prunedLinks = document.querySelectorAll("a[href]").length;
  const paragraphLength = Array.from(document.querySelectorAll("p")).reduce(
    (total, paragraph) => total + (paragraph.textContent ?? "").trim().length,
    0,
  );

  let contentHtml = "";
  let title = "";
  let text = "";
  try {
    const reader = new Readability(document, { charThreshold: 0, keepClasses: false });
    const article = reader.parse();
    if (article !== null && typeof article.content === "string") {
      contentHtml = article.content;
      title = stripControlChars((article.title ?? "").trim());
      text = stripControlChars((article.textContent ?? "").trim());
    }
  } catch {
    contentHtml = "";
  }

  // Portal/listing pages (div-soup feeds, few paragraphs, many links) make
  // Readability keep only one featured block. Detect the low coverage and
  // fall back to the pruned main container so every feed card survives.
  const articleLength = text.replace(/\s+/g, " ").trim().length;
  const listingLike =
    prunedLength > 0 &&
    prunedLinks >= 12 &&
    paragraphLength < prunedLength * 0.25 &&
    articleLength < prunedLength * 0.5;

  if (contentHtml.length === 0 || text.length === 0 || listingLike) {
    const body = document.documentElement === null ? null : document.body;
    let root: Element | null = body;
    if (body !== null) {
      const bodyTextLength = (body.textContent ?? "").replace(/\s+/g, " ").trim().length;
      const candidates = ["main", "[role='main']", "#main", "#content", "#maincontent"];
      for (const selector of candidates) {
        const candidate = document.querySelector(selector);
        if (candidate === null) {
          continue;
        }
        const candidateLinks = candidate.querySelectorAll("a[href]").length;
        const candidateTextLength = (candidate.textContent ?? "")
          .replace(/\s+/g, " ")
          .trim().length;
        if (candidateLinks >= prunedLinks * 0.7 && candidateTextLength >= bodyTextLength * 0.7) {
          root = candidate;
          break;
        }
      }
    }
    contentHtml = root?.innerHTML ?? "";
    text = stripControlChars((root?.textContent ?? "").trim());
    title = documentTitle.length > 0 ? documentTitle : firstHeading(document);
  }

  let links: PageLink[] = [];
  let images: PageImage[] = [];
  let heading = "";
  if (contentHtml.trim().length > 0) {
    const content = parseDocument(`<html><body>${contentHtml}</body></html>`);
    absolutizeUrls(content, pageUrl);
    const serialized =
      content.documentElement === null
        ? undefined
        : (content.body?.innerHTML ?? content.documentElement.innerHTML);
    if (serialized !== undefined && serialized.length > 0) {
      contentHtml = serialized;
    }
    links = collectLinks(content, pageUrl);
    images = collectImages(content, pageUrl);
    heading = firstHeading(content);
  }
  const extractedTitle = title.length > 0 ? title : documentTitle;

  const safeHeading = stripControlChars(heading);
  const safeTitle = stripControlChars(extractedTitle);
  return {
    title:
      safeHeading.length > 0 && (safeTitle.length === 0 || safeTitle === documentTitle)
        ? safeHeading
        : safeTitle.length > 0
          ? safeTitle
          : stripControlChars(pageUrl),
    html: stripControlChars(contentHtml),
    text: stripControlChars(text),
    links,
    images,
  };
}
