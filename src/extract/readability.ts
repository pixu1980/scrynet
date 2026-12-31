import { Readability } from "@mozilla/readability";
import { parseHTML } from "linkedom";
import { resolveLink } from "../fetch/url.js";
import { stripControlChars, stripControlCharsPreserveLayout } from "../sanitize.js";
import { isDecorativeImage, isHiddenElement, visibleTextContent } from "./dom.js";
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
    const text = stripControlChars((anchor.textContent ?? "").replace(/\s+/g, " ").trim());
    if (text.length === 0) {
      const images = Array.from(anchor.querySelectorAll("img"));
      if (images.length > 0 && images.every((image) => isDecorativeImage(image))) {
        continue;
      }
    }
    seen.set(url, index);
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
    if (isDecorativeImage(image)) {
      continue;
    }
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

function normalizedText(value: string | null | undefined): string {
  return (value ?? "").replace(/\s+/g, " ").trim();
}

function textLength(element: Element | null): number {
  return element === null ? 0 : normalizedText(visibleTextContent(element)).length;
}

function findMainContainer(document: Document): Element | null {
  for (const selector of ["main", "[role='main']", "#main", "#content", "#maincontent"]) {
    const candidate = document.querySelector(selector);
    if (candidate === null) {
      continue;
    }
    const candidateLength = textLength(candidate);
    if (candidate.tagName.toUpperCase() === "MAIN" && candidateLength > 0) {
      for (const innerSelector of [
        "turbo-frame#repo-content-turbo-frame",
        "turbo-frame",
        "react-app",
        "[role='main']",
      ]) {
        for (const inner of Array.from(candidate.querySelectorAll(innerSelector))) {
          const innerLength = textLength(inner);
          if (innerLength >= 80 && innerLength >= candidateLength * 0.6) {
            return inner;
          }
        }
      }
    }
    return candidate;
  }
  return null;
}

const CARD_SELECTOR =
  "article, [data-post-card], [data-post-feed-item], .article-card, .post-card, .news-item, .card";

function countCardItems(root: Element): number {
  const seen = new Set<Element>();
  for (const element of Array.from(root.querySelectorAll(CARD_SELECTOR))) {
    if (element.querySelector("a[href]") === null) {
      continue;
    }
    seen.add(element);
  }
  return seen.size;
}

function countHtmlLinks(html: string): number {
  if (html.trim().length === 0) {
    return 0;
  }
  return parseDocument(`<html><body>${html}</body></html>`).querySelectorAll("a[href]").length;
}

function metaSiteName(document: Document): string {
  for (const selector of ["meta[property='og:site_name']", "meta[name='application-name']"]) {
    const content = document.querySelector(selector)?.getAttribute("content");
    const name = normalizedText(content);
    if (name.length > 0) {
      return name;
    }
  }
  return "";
}

function isGenericTitle(title: string, pageUrl: string, siteName: string): boolean {
  const normalized = normalizedText(title).toLowerCase();
  if (normalized.length === 0) {
    return true;
  }
  try {
    const host = new URL(pageUrl).hostname.toLowerCase();
    const bareHost = host.replace(/^www\./, "");
    if (normalized === host || normalized === bareHost) {
      return true;
    }
  } catch {
    // Keep checking the other generic signals when the URL is malformed.
  }
  if (siteName.length > 0 && normalized === siteName.toLowerCase()) {
    return true;
  }
  return /^(untitled( document)?|site title|site name|home|homepage|index|welcome|blog|page)$/.test(
    normalized,
  );
}

function snapshotRoot(element: Element | null): RootSnapshot | null {
  if (element === null) {
    return null;
  }
  return {
    linkCount: element.querySelectorAll("a[href]").length,
    textLength: textLength(element),
    cardCount: countCardItems(element),
    html: element.innerHTML,
    text: stripControlCharsPreserveLayout(visibleTextContent(element, true).trim()),
  };
}

interface RootSnapshot {
  readonly linkCount: number;
  readonly textLength: number;
  readonly cardCount: number;
  readonly html: string;
  readonly text: string;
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

export type ExtractionMode = "reader" | "full";

export function extractPage(
  html: string,
  pageUrl: string,
  selectors: readonly string[],
  mode: ExtractionMode = "reader",
): ExtractedPage {
  if (html.trim().length === 0) {
    return { title: pageUrl, html: "", text: "", links: [], images: [] };
  }
  const document = parseDocument(html);
  const documentTitle = safeDocumentTitle(document);
  const siteName = metaSiteName(document);
  pruneBoilerplate(document);
  stripElements(document, selectors);

  const prunedRootText = normalizedText(
    visibleTextContent(document.body ?? document.documentElement),
  );
  const prunedLength = prunedRootText.length;
  const prunedLinks = document.querySelectorAll("a[href]").length;
  const paragraphLength = Array.from(document.querySelectorAll("p")).reduce(
    (total, paragraph) =>
      total + (isHiddenElement(paragraph) ? 0 : visibleTextContent(paragraph).trim().length),
    0,
  );
  const bodySnapshot = snapshotRoot(document.body);
  const mainSnapshot = snapshotRoot(findMainContainer(document));

  let contentHtml = "";
  let title = "";
  let text = "";
  if (mode === "full") {
    const root = mainSnapshot ?? bodySnapshot;
    contentHtml = root?.html ?? "";
    text = stripControlCharsPreserveLayout(root?.text ?? "");
    title = documentTitle;
  } else {
    try {
      // Readability mutates the parsed document, so keep the pruned snapshots above.
      const reader = new Readability(document, { charThreshold: 0, keepClasses: false });
      const article = reader.parse();
      if (article !== null && typeof article.content === "string") {
        contentHtml = article.content;
        title = stripControlChars((article.title ?? "").trim());
        text = stripControlCharsPreserveLayout((article.textContent ?? "").trim());
      }
    } catch {
      contentHtml = "";
    }
  }

  if (contentHtml.trim().length > 0) {
    const contentDoc = parseDocument(`<html><body>${contentHtml}</body></html>`);
    const visible = stripControlCharsPreserveLayout(
      visibleTextContent(contentDoc.body ?? contentDoc.documentElement, true).trim(),
    );
    if (visible.length > 0) {
      text = visible;
    }
  }

  // Listing/feed pages (div-soup feeds, many cards) make Readability keep only
  // a featured block. Detect the low link/text coverage and fall back to the
  // pruned main container so every feed/tag link survives.
  const articleLength = normalizedText(text).length;
  const extractedLinkCount = countHtmlLinks(contentHtml);
  const mainReal =
    mainSnapshot !== null &&
    (mainSnapshot.textLength >= 80 || mainSnapshot.linkCount >= 3 || mainSnapshot.cardCount >= 5);
  const extractedHasPayload =
    /<(?:script|template|style)\b/i.test(contentHtml) || /application\/json/i.test(contentHtml);
  const extractedHasCustomShell =
    /<(?:turbo-frame|rails-partial|react-partial|react-app|include-fragment|task-lists)\b/i.test(
      contentHtml,
    );
  const mainListing =
    mainSnapshot !== null &&
    mainSnapshot.cardCount >= 5 &&
    mainSnapshot.linkCount >= 5 &&
    (extractedLinkCount < mainSnapshot.linkCount * 0.7 ||
      articleLength < mainSnapshot.textLength * 0.5);
  const legacyListing =
    prunedLength > 0 &&
    prunedLinks >= 12 &&
    paragraphLength < prunedLength * 0.25 &&
    articleLength < prunedLength * 0.5;
  const listingLike = legacyListing || mainListing;
  const mainPreferred =
    mainSnapshot !== null &&
    mainReal &&
    (extractedHasPayload ||
      extractedHasCustomShell ||
      listingLike ||
      articleLength < mainSnapshot.textLength * 0.5 ||
      extractedLinkCount < mainSnapshot.linkCount * 0.7);

  if (
    mode !== "full" &&
    (contentHtml.length === 0 || text.length === 0 || listingLike || mainPreferred)
  ) {
    let root = bodySnapshot;
    const mainCoversPage =
      mainSnapshot !== null &&
      (mainListing ||
        (mainSnapshot.linkCount >= prunedLinks * 0.7 &&
          (bodySnapshot === null || mainSnapshot.textLength >= bodySnapshot.textLength * 0.7)));
    const preferMainOverBody =
      mainSnapshot !== null &&
      mainReal &&
      (mainPreferred ||
        mainListing ||
        mainCoversPage ||
        bodySnapshot === null ||
        mainSnapshot.textLength >= bodySnapshot.textLength * 0.5);
    if (preferMainOverBody && mainSnapshot !== null) {
      root = mainSnapshot;
    }
    contentHtml = root?.html ?? "";
    text = stripControlCharsPreserveLayout(root?.text ?? "");
    title = documentTitle;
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

  const safeHeading = stripControlChars(heading);
  const baseTitle = stripControlChars(title.length > 0 ? title : documentTitle);
  const genericTitle = isGenericTitle(baseTitle, pageUrl, siteName);
  const useHeading =
    safeHeading.length > 0 && (baseTitle.length === 0 || (!listingLike && genericTitle));
  return {
    title: useHeading ? safeHeading : baseTitle.length > 0 ? baseTitle : stripControlChars(pageUrl),
    html: stripControlCharsPreserveLayout(contentHtml),
    text: stripControlCharsPreserveLayout(text),
    links,
    images,
  };
}
