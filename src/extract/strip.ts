import { isDecorativeImage, isHiddenElement, visibleTextContent } from "./dom.js";

/** Remove every element matching the blocklist selectors from the document. */
export function stripElements(document: Document, selectors: readonly string[]): number {
  let removed = 0;
  for (const selector of selectors) {
    let matches: Element[];
    try {
      matches = Array.from(document.querySelectorAll(selector));
    } catch {
      continue;
    }
    for (const element of matches) {
      element.remove();
      removed += 1;
    }
  }
  return removed;
}

const NOISE_CLASS_PATTERN =
  /(^|[-_ ])(header|menu|submenu|tagmenu|linksubmenu|linkmenu|voci|mobile-menu|mobile-menu-item|nav|navbar|navigation|breadcrumb|breadcrumbs|sidebar|widget|banner\w*|promo\w*|spon\w*|advert\w*|ads?|cookie|consent|newsletter|subscribe|social|share|search|popup|modal|overlay|tags?|label-evidenza|trend|trends|fancy\w*|download-item|thumb\w*|img-wrapper|skiplink|skip-link|screen-reader-text|jetpack\w*|author-grid|leaderboard\w*|is-hidden)(\d|[-_ ]|$)/;

const NOISE_TAGS = new Set([
  "NAV",
  "FOOTER",
  "ASIDE",
  "FORM",
  "BUTTON",
  "SELECT",
  "TEXTAREA",
  "INPUT",
  "SVG",
  "CANVAS",
  "DIALOG",
  "TEMPLATE",
  "SCRIPT",
  "STYLE",
  "NOSCRIPT",
  "LINK",
  "META",
  "BASE",
]);

function paragraphTextLength(element: Element): number {
  let total = 0;
  for (const paragraph of Array.from(element.querySelectorAll("p"))) {
    total += (paragraph.textContent ?? "").trim().length;
  }
  return total;
}

function isNoiseClassElement(element: Element): boolean {
  if (element.hasAttribute("data-label-evidenza")) {
    return true;
  }
  const signature =
    `${element.getAttribute("class") ?? ""} ${element.getAttribute("id") ?? ""}`.toLowerCase();
  if (signature.trim().length === 0) {
    return false;
  }
  return NOISE_CLASS_PATTERN.test(signature);
}

/**
 * Heuristic boilerplate pruning for pages without semantic landmarks (portal
 * homepages, div-soup layouts): removes navigation/menus/sidebars/widgets by
 * tag, role and class/id patterns while protecting elements with real prose.
 */
export function pruneBoilerplate(document: Document): number {
  let removed = 0;
  const protectedTags = new Set(["BODY", "HTML", "MAIN", "ARTICLE"]);
  for (const element of Array.from(document.querySelectorAll("*"))) {
    const tag = element.tagName.toUpperCase();
    if (protectedTags.has(tag)) {
      continue;
    }
    if (tag === "IMG" && isDecorativeImage(element)) {
      element.remove();
      removed += 1;
      continue;
    }
    const role = (element.getAttribute("role") ?? "").toLowerCase();
    const hidden = isHiddenElement(element);
    const tagNoise =
      NOISE_TAGS.has(tag) ||
      role === "navigation" ||
      role === "banner" ||
      role === "contentinfo" ||
      role === "search" ||
      role === "complementary" ||
      hidden;
    const visibleHeading =
      tag === "HEADER" &&
      Array.from(element.querySelectorAll("h1, h2, h3, h4, h5, h6")).some(
        (heading) => !isHiddenElement(heading) && visibleTextContent(heading).trim().length > 0,
      );
    const headerHasProse =
      tag === "HEADER" &&
      Array.from(element.querySelectorAll("p")).some(
        (paragraph) =>
          !isHiddenElement(paragraph) && visibleTextContent(paragraph).trim().length > 0,
      );
    const chromeNavHeader =
      tag === "HEADER" &&
      element.querySelector("nav") !== null &&
      !visibleHeading &&
      !headerHasProse;
    const contentHeader =
      tag === "HEADER" &&
      !chromeNavHeader &&
      (visibleHeading ||
        element.querySelector("a[href]") !== null ||
        (element.parentElement !== null &&
          element.parentElement.closest("main, article, section") !== null));
    const tagHeaderNoise = tag === "HEADER" && !contentHeader;
    const contentFooter =
      tag === "FOOTER" &&
      element.parentElement !== null &&
      element.parentElement.closest("article") !== null;
    const classNoise = isNoiseClassElement(element);
    if (contentFooter) {
      continue;
    }
    if (!tagNoise && !tagHeaderNoise && !classNoise) {
      continue;
    }
    if (element.querySelector("article") !== null) {
      continue;
    }
    if (classNoise && paragraphTextLength(element) > 200) {
      continue;
    }
    if ((tagNoise || tagHeaderNoise) && paragraphTextLength(element) > 200) {
      continue;
    }
    element.remove();
    removed += 1;
  }
  return removed;
}
