import type { Bookmark, HistoryEntry } from "../state/state.js";

export interface AddressSuggestion {
  readonly url: string;
  readonly title: string;
  readonly kind: "bookmark" | "history";
}

/** Address bar suggestions from bookmarks and history, best matches first. */
export function addressSuggestions(
  input: string,
  bookmarks: readonly Bookmark[],
  history: readonly HistoryEntry[],
  limit = 8,
): AddressSuggestion[] {
  const needle = input.trim().toLowerCase();
  if (needle.length === 0) {
    return [];
  }
  const seen = new Set<string>();
  const out: AddressSuggestion[] = [];
  const matches = (url: string, title: string): boolean =>
    url.toLowerCase().includes(needle) || title.toLowerCase().includes(needle);
  for (const bookmark of bookmarks) {
    if (seen.has(bookmark.url) || !matches(bookmark.url, bookmark.title)) {
      continue;
    }
    seen.add(bookmark.url);
    out.push({ url: bookmark.url, title: bookmark.title, kind: "bookmark" });
    if (out.length >= limit) {
      return out;
    }
  }
  for (let index = history.length - 1; index >= 0; index -= 1) {
    const entry = history[index];
    if (entry === undefined || seen.has(entry.url) || !matches(entry.url, entry.title)) {
      continue;
    }
    seen.add(entry.url);
    out.push({ url: entry.url, title: entry.title, kind: "history" });
    if (out.length >= limit) {
      return out;
    }
  }
  return out;
}
