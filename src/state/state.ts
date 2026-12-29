import { chmodSync, existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { defaultConfig, type ScrynetConfig } from "../config/config.js";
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

export const LINE_WIDTH_CHOICES = [60, 72, 88, 120, "full"] as const;
export type LineWidthSetting = (typeof LINE_WIDTH_CHOICES)[number];
export const IMAGE_CHOICES = ["auto", "off"] as const;
export type ImageSetting = (typeof IMAGE_CHOICES)[number];
export const SEARCH_ENGINE_CHOICES = ["duckduckgo", "google", "none"] as const;
export type SearchEngineSetting = (typeof SEARCH_ENGINE_CHOICES)[number];
export const TIMEOUT_CHOICES = ["5s", "10s", "15s", "30s"] as const;
export type TimeoutPreset = (typeof TIMEOUT_CHOICES)[number];
export const RATE_LIMIT_CHOICES = ["off", "250ms", "500ms", "1s"] as const;
export type RateLimitPreset = (typeof RATE_LIMIT_CHOICES)[number];
export const CACHE_TTL_CHOICES = ["off", "15m", "1h", "24h"] as const;
export type CacheTtlPreset = (typeof CACHE_TTL_CHOICES)[number];

export const TIMEOUT_MS: Record<TimeoutPreset, number> = {
  "5s": 5000,
  "10s": 10000,
  "15s": 15000,
  "30s": 30000,
};
export const RATE_LIMIT_MS: Record<RateLimitPreset, number> = {
  off: 0,
  "250ms": 250,
  "500ms": 500,
  "1s": 1000,
};
export const CACHE_TTL_SECONDS: Record<CacheTtlPreset, number> = {
  off: 0,
  "15m": 900,
  "1h": 3600,
  "24h": 86400,
};

export interface SettingsState {
  readonly theme: ThemeName;
  readonly lineWidth: LineWidthSetting;
  readonly reducedMotion: boolean;
  readonly images: ImageSetting;
  readonly restoreSession: boolean;
  readonly startPage: string;
  readonly searchEngine: SearchEngineSetting;
  readonly headless: boolean;
  readonly mirror: boolean;
  readonly timeoutPreset: TimeoutPreset;
  readonly rateLimitPreset: RateLimitPreset;
  readonly cacheTtlPreset: CacheTtlPreset;
}

function nearestChoice<T extends string | number>(
  value: number,
  choices: readonly T[],
  numeric: (choice: T) => number,
): T {
  let best = choices[0];
  let bestDistance = Number.POSITIVE_INFINITY;
  for (const choice of choices) {
    const distance = Math.abs(numeric(choice) - value);
    if (distance < bestDistance) {
      best = choice;
      bestDistance = distance;
    }
  }
  if (best === undefined) {
    throw new Error("Empty settings choices");
  }
  return best;
}

function timeoutPresetFor(ms: number): TimeoutPreset {
  return nearestChoice(ms, TIMEOUT_CHOICES, (choice) => TIMEOUT_MS[choice]);
}

function rateLimitPresetFor(ms: number): RateLimitPreset {
  return nearestChoice(ms, RATE_LIMIT_CHOICES, (choice) => RATE_LIMIT_MS[choice]);
}

function cacheTtlPresetFor(seconds: number): CacheTtlPreset {
  return nearestChoice(seconds, CACHE_TTL_CHOICES, (choice) => CACHE_TTL_SECONDS[choice]);
}

function normalizeStartPage(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.length === 0 || trimmed.toLowerCase() === "blank") {
    return "blank";
  }
  try {
    const candidate = /^[a-z][a-z0-9+.-]*:/i.test(trimmed) ? trimmed : `https://${trimmed}`;
    const parsed = new URL(candidate);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return "blank";
    }
    return parsed.href;
  } catch {
    return "blank";
  }
}

export function defaultSettings(config: ScrynetConfig = defaultConfig()): SettingsState {
  return {
    theme: "mono",
    lineWidth: 88,
    reducedMotion: false,
    images: "auto",
    restoreSession: true,
    startPage: "blank",
    searchEngine: "duckduckgo",
    headless: config.headless.enabled,
    mirror: config.mirror.enabled,
    timeoutPreset: timeoutPresetFor(config.fetch.timeoutMs),
    rateLimitPreset: rateLimitPresetFor(config.fetch.rateLimitPerHostMs),
    cacheTtlPreset: cacheTtlPresetFor(config.fetch.cacheTtlSeconds),
  };
}

function oneOf<T extends string | number>(value: unknown, choices: readonly T[], fallback: T): T {
  if ((choices as readonly unknown[]).includes(value)) {
    return value as T;
  }
  return fallback;
}

function parseSettings(raw: unknown, config: ScrynetConfig): SettingsState {
  const base = defaultSettings(config);
  if (!isRecord(raw)) {
    return base;
  }
  return {
    theme: isThemeName(raw.theme) ? raw.theme : base.theme,
    lineWidth: oneOf(raw.lineWidth, LINE_WIDTH_CHOICES, base.lineWidth),
    reducedMotion: typeof raw.reducedMotion === "boolean" ? raw.reducedMotion : base.reducedMotion,
    images: oneOf(raw.images, IMAGE_CHOICES, base.images),
    restoreSession:
      typeof raw.restoreSession === "boolean" ? raw.restoreSession : base.restoreSession,
    startPage:
      typeof raw.startPage === "string" ? normalizeStartPage(raw.startPage) : base.startPage,
    searchEngine: oneOf(raw.searchEngine, SEARCH_ENGINE_CHOICES, base.searchEngine),
    headless: typeof raw.headless === "boolean" ? raw.headless : base.headless,
    mirror: typeof raw.mirror === "boolean" ? raw.mirror : base.mirror,
    timeoutPreset: oneOf(raw.timeoutPreset, TIMEOUT_CHOICES, base.timeoutPreset),
    rateLimitPreset: oneOf(raw.rateLimitPreset, RATE_LIMIT_CHOICES, base.rateLimitPreset),
    cacheTtlPreset: oneOf(raw.cacheTtlPreset, CACHE_TTL_CHOICES, base.cacheTtlPreset),
  };
}

export function loadSettings(
  env: NodeJS.ProcessEnv = process.env,
  home: string = homedir(),
  config: ScrynetConfig = defaultConfig(),
): SettingsState {
  return loadState(env, home, "settings.json", (raw) => parseSettings(raw, config));
}

export function normalizeSettings(settings: SettingsState): SettingsState {
  return parseSettings(settings, defaultConfig());
}

export function saveSettings(
  settings: SettingsState,
  env: NodeJS.ProcessEnv = process.env,
  home: string = homedir(),
): void {
  const safe = normalizeSettings(settings);
  saveState(env, home, "settings.json", safe);
}

/** Merge settings overrides over the base config for live/reloaded behaviour. */
export function effectiveConfig(base: ScrynetConfig, settings: SettingsState): ScrynetConfig {
  return {
    ...base,
    fetch: {
      ...base.fetch,
      timeoutMs: TIMEOUT_MS[settings.timeoutPreset],
      rateLimitPerHostMs: RATE_LIMIT_MS[settings.rateLimitPreset],
      cacheTtlSeconds: CACHE_TTL_SECONDS[settings.cacheTtlPreset],
    },
    headless: { ...base.headless, enabled: settings.headless },
    mirror: { ...base.mirror, enabled: settings.mirror },
  };
}

function clearStateFile(env: NodeJS.ProcessEnv, home: string, filename: string): void {
  const file = stateFile(env, home, filename);
  try {
    if (existsSync(file)) {
      unlinkSync(file);
    }
  } catch {
    // Best effort removal.
  }
}

export function clearHistory(env: NodeJS.ProcessEnv = process.env, home: string = homedir()): void {
  clearStateFile(env, home, "history.json");
}

export function clearBookmarks(
  env: NodeJS.ProcessEnv = process.env,
  home: string = homedir(),
): void {
  clearStateFile(env, home, "bookmarks.json");
}

export function clearSession(env: NodeJS.ProcessEnv = process.env, home: string = homedir()): void {
  clearStateFile(env, home, "session.json");
}

export function clearSettings(
  env: NodeJS.ProcessEnv = process.env,
  home: string = homedir(),
): void {
  clearStateFile(env, home, "settings.json");
}
