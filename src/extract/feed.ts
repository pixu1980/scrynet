import { DOMParser, parseHTML } from "linkedom";
import { resolveLink } from "../fetch/url.js";
import { stripControlChars, stripControlCharsPreserveLayout } from "../sanitize.js";
import type { ExtractedPage, PageImage, PageLink } from "./readability.js";

export interface FeedLink {
  readonly title: string;
  readonly url: string;
  readonly type: string;
}

function clean(text: string): string {
  return stripControlChars(text.replace(/\s+/g, " ").trim());
}

/** Discover RSS/Atom alternate feed links in an HTML document. */
export function discoverFeedLinks(html: string, baseUrl: string): FeedLink[] {
  if (html.trim().length === 0) {
    return [];
  }
  const { document } = parseHTML(html);
  const links: FeedLink[] = [];
  const seen = new Set<string>();
  for (const link of Array.from(document.querySelectorAll("link[href]"))) {
    const rel = (link.getAttribute("rel") ?? "").toLowerCase();
    const type = (link.getAttribute("type") ?? "").toLowerCase();
    const href = link.getAttribute("href");
    if (href === null || !rel.split(/\s+/).includes("alternate")) {
      continue;
    }
    if (!type.includes("rss") && !type.includes("atom") && !type.includes("xml")) {
      continue;
    }
    const url = resolveLink(baseUrl, href);
    if (url === null || seen.has(url)) {
      continue;
    }
    seen.add(url);
    links.push({
      title: clean(link.getAttribute("title") ?? "") || url,
      url,
      type: type.length > 0 ? type : "application/rss+xml",
    });
  }
  return links;
}

export function isFeedDocument(body: string, contentType = ""): boolean {
  const type = contentType.split(";")[0]?.trim().toLowerCase() ?? "";
  if (
    type === "application/rss+xml" ||
    type === "application/atom+xml" ||
    type === "application/xml" ||
    type === "text/xml"
  ) {
    return /<(?:rss|feed|rdf:RDF)\b/i.test(body);
  }
  return /^\s*(?:<\?xml[^>]*>\s*)?<(?:rss|feed|rdf:RDF)\b/i.test(body);
}

function escapeHtml(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function childValue(element: Element, names: readonly string[]): string {
  for (const child of Array.from(element.children)) {
    const tag = child.tagName.toLowerCase();
    if (names.includes(tag)) {
      const href = child.getAttribute("href");
      if (tag === "link" && href !== null && href.length > 0) {
        return href;
      }
      return child.textContent ?? "";
    }
  }
  return "";
}

function htmlToText(value: string): string {
  if (value.trim().length === 0) {
    return "";
  }
  const { document } = parseHTML(`<html><body>${value}</body></html>`);
  return stripControlCharsPreserveLayout((document.body?.textContent ?? "").trim());
}

function textToParagraphs(text: string): string {
  const chunks = text
    .split(/\n{2,}|\r\n\r\n/)
    .map((chunk) => clean(chunk))
    .filter((chunk) => chunk.length > 0);
  if (chunks.length === 0) {
    return "";
  }
  return chunks.map((chunk) => `<p>${escapeHtml(chunk)}</p>`).join("");
}

/** Parse an RSS/Atom document into the standard ExtractedPage document model. */
export function parseFeedDocument(body: string, feedUrl: string): ExtractedPage {
  const document = new DOMParser().parseFromString(body, "text/xml") as unknown as Document;
  const feedTitle = clean(
    document.querySelector("channel > title")?.textContent ??
      document.querySelector("feed > title")?.textContent ??
      document.querySelector("title")?.textContent ??
      "",
  );
  const title = feedTitle.length > 0 ? feedTitle : feedUrl;
  const items = Array.from(document.querySelectorAll("item, entry"));
  const links: PageLink[] = [];
  const images: PageImage[] = [];
  const linkSeen = new Map<string, number>();
  const imageSeen = new Set<string>();
  const addLink = (url: string, text: string): number | null => {
    const resolved = resolveLink(feedUrl, url) ?? (/^https?:\/\//i.test(url) ? url : null);
    if (resolved === null) {
      return null;
    }
    const existing = linkSeen.get(resolved);
    if (existing !== undefined) {
      return existing;
    }
    const index = links.length + 1;
    linkSeen.set(resolved, index);
    links.push({
      index,
      text: clean(text).length > 0 ? clean(text) : resolved,
      url: stripControlChars(resolved),
    });
    return index;
  };
  const addImage = (url: string, alt: string): void => {
    const resolved = resolveLink(feedUrl, url) ?? (/^https?:\/\//i.test(url) ? url : null);
    if (resolved === null || imageSeen.has(resolved)) {
      return;
    }
    imageSeen.add(resolved);
    images.push({
      index: images.length + 1,
      alt: clean(alt),
      url: stripControlChars(resolved),
    });
  };
  const articleHtml: string[] = [`<h1>${escapeHtml(title)}</h1>`];
  const textParts: string[] = [title];
  for (const item of items) {
    const itemTitle = clean(childValue(item, ["title"]));
    const rawLink = childValue(item, ["link"]);
    const linkUrl = rawLink.trim();
    const rawDescription = childValue(item, [
      "description",
      "summary",
      "content:encoded",
      "content",
    ]);
    const description = htmlToText(rawDescription);
    const date = clean(childValue(item, ["pubdate", "updated", "published", "date"]));
    const linkIndex = linkUrl.length > 0 ? addLink(linkUrl, itemTitle || linkUrl) : null;
    if (rawDescription.trim().length > 0) {
      const { document: contentDoc } = parseHTML(`<html><body>${rawDescription}</body></html>`);
      for (const image of Array.from(contentDoc.querySelectorAll("img"))) {
        const src = image.getAttribute("src");
        if (src !== null) {
          addImage(src, image.getAttribute("alt") ?? "");
        }
      }
      for (const anchor of Array.from(contentDoc.querySelectorAll("a[href]"))) {
        const href = anchor.getAttribute("href");
        if (href !== null) {
          addLink(href, anchor.textContent ?? href);
        }
      }
    }
    const heading = escapeHtml(itemTitle || linkUrl);
    const readMore =
      linkUrl.length > 0 && linkIndex !== null
        ? `<p><a href="${escapeHtml(linkUrl)}">Read more</a></p>`
        : "";
    articleHtml.push(
      `<article><h2>${heading}</h2>${date.length > 0 ? `<p>${escapeHtml(date)}</p>` : ""}${readMore}${textToParagraphs(description)}</article>`,
    );
    textParts.push(itemTitle, date, description);
  }
  const html = articleHtml.join("\n");
  return {
    title,
    html,
    text: textParts.filter((part) => part.length > 0).join("\n"),
    links,
    images,
  };
}
