import type { PageLink } from "../extract/readability.js";
import type { Bookmark, HistoryEntry } from "../state/state.js";

export const START_URLS = new Set(["start", "scrynet://start", "about:start", "scrynet:start"]);

export function isStartUrl(raw: string): boolean {
  return START_URLS.has(raw.trim().toLowerCase());
}

export interface StartPageContent {
  readonly title: string;
  readonly markdown: string;
  readonly links: PageLink[];
  readonly text: string;
}

/** Build the internal start page markdown from bookmarks and most visited history. */
export function buildStartPage(
  bookmarks: readonly Bookmark[],
  history: readonly HistoryEntry[],
): StartPageContent {
  const links: PageLink[] = [];
  const seen = new Set<string>();
  const addLink = (url: string, title: string): number | null => {
    const existing = links.find((link) => link.url === url);
    if (existing !== undefined) {
      return existing.index;
    }
    if (seen.has(url)) {
      return null;
    }
    seen.add(url);
    const index = links.length + 1;
    links.push({ index, url, text: title.length > 0 ? title : url });
    return index;
  };
  const lines: string[] = ["# Start", "", "## Favorites", ""];
  if (bookmarks.length === 0) {
    lines.push("No bookmarks yet. Press m on a page to save it.");
  } else {
    for (const bookmark of bookmarks.slice(0, 20)) {
      const index = addLink(bookmark.url, bookmark.title);
      if (index !== null) {
        const folder = bookmark.folder !== undefined ? ` (${bookmark.folder})` : "";
        lines.push(`- [${bookmark.title || bookmark.url}][${index}]${folder}`);
      }
    }
  }
  const counts = new Map<string, { url: string; title: string; count: number }>();
  for (const entry of history) {
    const current = counts.get(entry.url);
    if (current === undefined) {
      counts.set(entry.url, { url: entry.url, title: entry.title, count: 1 });
    } else {
      current.count += 1;
      if (entry.title.length > 0) {
        current.title = entry.title;
      }
    }
  }
  const visited = [...counts.values()].sort((a, b) => b.count - a.count).slice(0, 10);
  lines.push("", "## Most visited", "");
  if (visited.length === 0) {
    lines.push("No history yet.");
  } else {
    for (const item of visited) {
      const index = addLink(item.url, item.title);
      if (index !== null) {
        lines.push(`- [${item.title || item.url}][${index}] — ${item.count} visits`);
      }
    }
  }
  lines.push("", "## Links", ...links.map((link) => `[${link.index}] ${link.url}`));
  const markdown = lines.join("\n");
  return {
    title: "Start",
    markdown,
    links,
    text: markdown.replace(/^\[[0-9]+\] .*$/gm, "").trim(),
  };
}
