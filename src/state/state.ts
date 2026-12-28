import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { resolveStateDir } from "../config/paths.js";
import { stripControlChars } from "../sanitize.js";

export interface HistoryEntry {
  readonly url: string;
  readonly title: string;
  readonly visitedAt: number;
}

export interface Bookmark {
  readonly url: string;
  readonly title: string;
}

export interface SessionTab {
  readonly url: string;
  readonly title: string;
  readonly history: readonly string[];
  readonly historyIndex: number;
  readonly scroll: number;
}

export interface SessionState {
  readonly tabs: readonly SessionTab[];
  readonly active: number;
}

function readJson(file: string): unknown {
  if (!existsSync(file)) {
    return null;
  }
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

function writeJson(file: string, value: unknown): void {
  const dir = join(file, "..");
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  try {
    chmodSync(dir, 0o700);
  } catch {
    // Best effort on filesystems without POSIX modes.
  }
  writeFileSync(file, JSON.stringify(value, null, 2), { mode: 0o600 });
  try {
    chmodSync(file, 0o600);
  } catch {
    // Best effort.
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function parseHistory(raw: unknown): HistoryEntry[] {
  if (!Array.isArray(raw)) {
    return [];
  }
  const entries: HistoryEntry[] = [];
  for (const item of raw) {
    if (
      isRecord(item) &&
      typeof item.url === "string" &&
      typeof item.title === "string" &&
      typeof item.visitedAt === "number"
    ) {
      entries.push({
        url: stripControlChars(item.url),
        title: stripControlChars(item.title),
        visitedAt: item.visitedAt,
      });
    }
  }
  return entries;
}

/** Append a visit, collapsing consecutive duplicates and capping the list. */
export function appendHistory(
  entries: readonly HistoryEntry[],
  entry: HistoryEntry,
  max = 500,
): HistoryEntry[] {
  const next = [...entries];
  const last = next[next.length - 1];
  if (last !== undefined && last.url === entry.url) {
    next[next.length - 1] = entry;
  } else {
    next.push(entry);
  }
  return next.slice(-max);
}

export function loadHistory(
  env: NodeJS.ProcessEnv = process.env,
  home: string = homedir(),
): HistoryEntry[] {
  const file = join(resolveStateDir(env, home), "history.json");
  return parseHistory(readJson(file));
}

export function saveHistory(
  entries: readonly HistoryEntry[],
  env: NodeJS.ProcessEnv = process.env,
  home: string = homedir(),
): void {
  const safe = entries.map((entry) => ({
    ...entry,
    url: stripControlChars(entry.url),
    title: stripControlChars(entry.title),
  }));
  writeJson(join(resolveStateDir(env, home), "history.json"), safe);
}

function parseBookmarks(raw: unknown): Bookmark[] {
  if (!Array.isArray(raw)) {
    return [];
  }
  const bookmarks: Bookmark[] = [];
  for (const item of raw) {
    if (isRecord(item) && typeof item.url === "string" && typeof item.title === "string") {
      bookmarks.push({ url: stripControlChars(item.url), title: stripControlChars(item.title) });
    }
  }
  return bookmarks;
}

export function loadBookmarks(
  env: NodeJS.ProcessEnv = process.env,
  home: string = homedir(),
): Bookmark[] {
  const file = join(resolveStateDir(env, home), "bookmarks.json");
  return parseBookmarks(readJson(file));
}

export function saveBookmarks(
  bookmarks: readonly Bookmark[],
  env: NodeJS.ProcessEnv = process.env,
  home: string = homedir(),
): void {
  const safe = bookmarks.map((bookmark) => ({
    ...bookmark,
    url: stripControlChars(bookmark.url),
    title: stripControlChars(bookmark.title),
  }));
  writeJson(join(resolveStateDir(env, home), "bookmarks.json"), safe);
}

/** Add the bookmark, or remove it when the URL is already bookmarked. */
export function toggleBookmark(bookmarks: readonly Bookmark[], entry: Bookmark): Bookmark[] {
  if (bookmarks.some((bookmark) => bookmark.url === entry.url)) {
    return bookmarks.filter((bookmark) => bookmark.url !== entry.url);
  }
  return [...bookmarks, entry];
}

export function loadSession(
  env: NodeJS.ProcessEnv = process.env,
  home: string = homedir(),
): SessionState {
  const file = join(resolveStateDir(env, home), "session.json");
  const raw = readJson(file);
  if (!isRecord(raw) || !Array.isArray(raw.tabs) || typeof raw.active !== "number") {
    return { tabs: [], active: 0 };
  }
  const tabs: SessionTab[] = [];
  for (const item of raw.tabs) {
    if (typeof item === "string") {
      tabs.push({
        url: item,
        title: "",
        history: [item],
        historyIndex: 0,
        scroll: 0,
      });
      continue;
    }
    if (!isRecord(item) || typeof item.url !== "string" || item.url.length === 0) {
      continue;
    }
    const history = Array.isArray(item.history)
      ? item.history.filter((entry): entry is string => typeof entry === "string")
      : [item.url];
    const safeHistory = history.length > 0 ? history : [item.url];
    const rawIndex = typeof item.historyIndex === "number" ? Math.floor(item.historyIndex) : 0;
    tabs.push({
      url: item.url,
      title: typeof item.title === "string" ? item.title : "",
      history: safeHistory,
      historyIndex: Math.max(0, Math.min(rawIndex, safeHistory.length - 1)),
      scroll: typeof item.scroll === "number" && item.scroll > 0 ? Math.floor(item.scroll) : 0,
    });
  }
  return {
    tabs,
    active: Math.max(0, Math.min(raw.active, Math.max(0, tabs.length - 1))),
  };
}

export function saveSession(
  session: SessionState,
  env: NodeJS.ProcessEnv = process.env,
  home: string = homedir(),
): void {
  const safe: SessionState = {
    active: session.active,
    tabs: session.tabs.map((tab) => ({
      ...tab,
      url: stripControlChars(tab.url),
      title: stripControlChars(tab.title),
      history: tab.history.map((entry) => stripControlChars(entry)),
    })),
  };
  writeJson(join(resolveStateDir(env, home), "session.json"), safe);
}
