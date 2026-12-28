import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { resolveStateDir } from "../config/paths.js";
import { stripControlChars } from "../sanitize.js";
import { isThemeName, type ThemeName } from "../theme.js";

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

function stateFile(env: NodeJS.ProcessEnv, home: string, filename: string): string {
  return join(resolveStateDir(env, home), filename);
}

function loadState<T>(
  env: NodeJS.ProcessEnv,
  home: string,
  filename: string,
  parse: (raw: unknown) => T,
): T {
  return parse(readJson(stateFile(env, home, filename)));
}

function saveState(env: NodeJS.ProcessEnv, home: string, filename: string, value: unknown): void {
  writeJson(stateFile(env, home, filename), value);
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
  return loadState(env, home, "history.json", parseHistory);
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
  saveState(env, home, "history.json", safe);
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
  return loadState(env, home, "bookmarks.json", parseBookmarks);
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
  saveState(env, home, "bookmarks.json", safe);
}

/** Add the bookmark, or remove it when the URL is already bookmarked. */
export function toggleBookmark(bookmarks: readonly Bookmark[], entry: Bookmark): Bookmark[] {
  if (bookmarks.some((bookmark) => bookmark.url === entry.url)) {
    return bookmarks.filter((bookmark) => bookmark.url !== entry.url);
  }
  return [...bookmarks, entry];
}

function parseSession(raw: unknown): SessionState {
  if (!isRecord(raw) || !Array.isArray(raw.tabs) || typeof raw.active !== "number") {
    return { tabs: [], active: 0 };
  }
  const tabs: SessionTab[] = [];
  for (const item of raw.tabs) {
    if (typeof item === "string") {
      tabs.push({ url: item, title: "", history: [item], historyIndex: 0, scroll: 0 });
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
      url: stripControlChars(item.url),
      title: typeof item.title === "string" ? stripControlChars(item.title) : "",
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

export function loadSession(
  env: NodeJS.ProcessEnv = process.env,
  home: string = homedir(),
): SessionState {
  return loadState(env, home, "session.json", parseSession);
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
  saveState(env, home, "session.json", safe);
}

export interface SettingsState {
  readonly theme: ThemeName;
}

function parseSettings(raw: unknown): SettingsState {
  if (!isRecord(raw) || !isThemeName(raw.theme)) {
    return { theme: "mono" };
  }
  return { theme: raw.theme };
}

export function loadSettings(
  env: NodeJS.ProcessEnv = process.env,
  home: string = homedir(),
): SettingsState {
  return loadState(env, home, "settings.json", parseSettings);
}

export function saveSettings(
  settings: SettingsState,
  env: NodeJS.ProcessEnv = process.env,
  home: string = homedir(),
): void {
  saveState(env, home, "settings.json", { theme: settings.theme });
}
