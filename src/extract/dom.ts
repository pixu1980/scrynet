const SKIPPED_TEXT_TAGS = new Set([
  "SCRIPT",
  "STYLE",
  "TEMPLATE",
  "NOSCRIPT",
  "SVG",
  "CANVAS",
  "IFRAME",
]);

const VISUALLY_HIDDEN_CLASS = /sr-only|visually-?hidden|screen-reader-text/i;

/** True when an element is hidden visually, for assistive tech, or by style. */
export function isHiddenElement(element: Element): boolean {
  if (element.hasAttribute("hidden") || element.getAttribute("aria-hidden") === "true") {
    return true;
  }
  const style = (element.getAttribute("style") ?? "").toLowerCase();
  if (/(?:^|;)\s*(?:display\s*:\s*none|visibility\s*:\s*hidden)\b/.test(style)) {
    return true;
  }
  const marker = `${element.getAttribute("class") ?? ""} ${element.getAttribute("id") ?? ""}`;
  return VISUALLY_HIDDEN_CLASS.test(marker);
}

/** Elements whose text is payload/code rather than visible page content. */
export function isNonContentElement(element: Element): boolean {
  const tag = element.tagName.toUpperCase();
  return SKIPPED_TEXT_TAGS.has(tag) || isHiddenElement(element);
}

function parseDimension(value: string | null): number | null {
  if (value === null) {
    return null;
  }
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}

/**
 * Decorative avatars and tiny icon images must not turn into repeated
 * `[image: @user]` placeholders in markdown or image lists.
 */
export function isDecorativeImage(image: Element): boolean {
  const marker =
    `${image.getAttribute("class") ?? ""} ${image.getAttribute("id") ?? ""} ${image.getAttribute("src") ?? ""}`.toLowerCase();
  if (
    /(?:^|[-_ ])avatar(?:[-_ ]|$)/.test(marker) ||
    /avatars\.githubusercontent\.com|gravatar\.com|userpic/.test(marker)
  ) {
    return true;
  }
  const parent = image.parentElement;
  if (parent !== null) {
    const parentMarker =
      `${parent.getAttribute("class") ?? ""} ${parent.getAttribute("id") ?? ""}`.toLowerCase();
    if (/(?:^|[-_ ])avatar(?:[-_ ]|$)/.test(parentMarker)) {
      return true;
    }
  }
  const alt = (image.getAttribute("alt") ?? "").trim();
  const width = parseDimension(image.getAttribute("width"));
  const height = parseDimension(image.getAttribute("height"));
  const small = (width !== null && width <= 48) || (height !== null && height <= 48);
  if (
    small &&
    (alt.startsWith("@") ||
      /avatar|gravatar|userpic|(?:^|[-_ ])(?:icon|emoji|reaction)(?:[-_ ]|$)/.test(marker))
  ) {
    return true;
  }
  return false;
}

/** Visible text of an element, ignoring scripts, JSON payloads and hidden nodes. */
export function visibleTextContent(element: Element, preserveLayout = false): string {
  let out = "";
  const walk = (node: Node): void => {
    if (node.nodeType === 3) {
      out += node.textContent ?? "";
      return;
    }
    if (node.nodeType !== 1) {
      return;
    }
    const child = node as Element;
    if (isNonContentElement(child)) {
      return;
    }
    if (child.tagName.toUpperCase() === "BR") {
      out += preserveLayout ? "\n" : " ";
      return;
    }
    for (const grandchild of Array.from(child.childNodes)) {
      walk(grandchild);
    }
  };
  walk(element);
  return out;
}
