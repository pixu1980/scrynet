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
