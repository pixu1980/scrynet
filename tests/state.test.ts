import { existsSync, mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parseConfig } from "../src/config/config.js";
import {
  appendHistory,
  clearBookmarks,
  clearHistory,
  clearSession,
  clearSettings,
  defaultSettings,
  effectiveConfig,
  loadBookmarks,
  loadHistory,
  loadSession,
  loadSettings,
  saveBookmarks,
  saveHistory,
  saveSession,
  saveSettings,
  toggleBookmark,
} from "../src/state/state.js";

describe("history", () => {
  it("round-trips entries through the XDG state dir", () => {
    const env = { XDG_STATE_HOME: mkdtempSync(join(tmpdir(), "scrynet-state-")) };
    expect(loadHistory(env, "/home/u")).toEqual([]);
    const entries = appendHistory([], { url: "https://ex.com/", title: "Ex", visitedAt: 1 });
    saveHistory(entries, env, "/home/u");
    expect(loadHistory(env, "/home/u")).toEqual(entries);
  });

  it("caps history length and de-duplicates consecutive visits", () => {
    let entries = appendHistory([], { url: "https://a.ex/", title: "A", visitedAt: 1 });
    entries = appendHistory(entries, { url: "https://a.ex/", title: "A2", visitedAt: 2 });
    expect(entries).toHaveLength(1);
    expect(entries[0]?.title).toBe("A2");
    for (let i = 0; i < 5; i += 1) {
      entries = appendHistory(
        entries,
        { url: `https://b.ex/${i}`, title: `B${i}`, visitedAt: 10 + i },
        3,
      );
    }
    expect(entries).toHaveLength(3);
    expect(entries[2]?.url).toBe("https://b.ex/4");
  });

  it("returns an empty history for corrupt files", () => {
    const root = mkdtempSync(join(tmpdir(), "scrynet-state-"));
    mkdirSync(join(root, "scrynet"), { recursive: true });
    writeFileSync(join(root, "scrynet", "history.json"), "{oops");
    expect(loadHistory({ XDG_STATE_HOME: root }, "/home/u")).toEqual([]);
  });
});

describe("bookmarks", () => {
  it("toggles bookmarks on and off by URL", () => {
    const entry = { url: "https://ex.com/", title: "Ex" };
    const added = toggleBookmark([], entry);
    expect(added).toEqual([entry]);
    expect(toggleBookmark(added, { url: "https://ex.com/", title: "Other" })).toEqual([]);
  });

  it("round-trips bookmarks", () => {
    const env = { XDG_STATE_HOME: mkdtempSync(join(tmpdir(), "scrynet-state-")) };
    const bookmarks = [{ url: "https://ex.com/", title: "Ex" }];
    saveBookmarks(bookmarks, env, "/home/u");
    expect(loadBookmarks(env, "/home/u")).toEqual(bookmarks);
  });
});

describe("session", () => {
  it("round-trips full tab records", () => {
    const env = { XDG_STATE_HOME: mkdtempSync(join(tmpdir(), "scrynet-session-state-")) };
    const session = {
      tabs: [
        {
          url: "https://ex.com/a",
          title: "A",
          history: ["https://ex.com/1", "https://ex.com/a"],
          historyIndex: 1,
          scroll: 12,
        },
        {
          url: "https://ex.com/b",
          title: "B",
          history: ["https://ex.com/b"],
          historyIndex: 0,
          scroll: 0,
        },
      ],
      active: 1,
    };
    saveSession(session, env, "/home/u");
    expect(loadSession(env, "/home/u")).toEqual(session);
  });

  it("migrates legacy string-only sessions", () => {
    const env = { XDG_STATE_HOME: mkdtempSync(join(tmpdir(), "scrynet-session-legacy-")) };
    mkdirSync(join(env.XDG_STATE_HOME, "scrynet"), { recursive: true });
    writeFileSync(
      join(env.XDG_STATE_HOME, "scrynet", "session.json"),
      JSON.stringify({ tabs: ["https://ex.com/a"], active: 0 }),
    );
    const session = loadSession(env, "/home/u");
    expect(session.tabs).toEqual([
      {
        url: "https://ex.com/a",
        title: "",
        history: ["https://ex.com/a"],
        historyIndex: 0,
        scroll: 0,
      },
    ]);
  });
});

describe("settings schema and persistence", () => {
  it("migrates legacy {theme} files and fills defaults", () => {
    const env = { XDG_STATE_HOME: mkdtempSync(join(tmpdir(), "scrynet-settings-migrate-")) };
    mkdirSync(join(env.XDG_STATE_HOME, "scrynet"), { recursive: true });
    writeFileSync(
      join(env.XDG_STATE_HOME, "scrynet", "settings.json"),
      JSON.stringify({ theme: "brand" }),
    );
    const settings = loadSettings(env, "/home/u");
    expect(settings).toMatchObject({
      theme: "brand",
      lineWidth: 88,
      reducedMotion: false,
      images: "auto",
      restoreSession: true,
      startPage: "blank",
      searchEngine: "duckduckgo",
      headless: true,
      mirror: false,
      timeoutPreset: "15s",
      rateLimitPreset: "1s",
      cacheTtlPreset: "1h",
    });
  });

  it("seeds network defaults from config.json and lets partial settings override them", () => {
    const env = { XDG_STATE_HOME: mkdtempSync(join(tmpdir(), "scrynet-settings-seed-")) };
    const config = parseConfig({
      fetch: { timeoutMs: 5000, rateLimitPerHostMs: 250, cacheTtlSeconds: 900 },
      headless: { enabled: false },
      mirror: { enabled: false },
    });
    expect(loadSettings(env, "/home/u", config)).toMatchObject({
      headless: false,
      mirror: false,
      timeoutPreset: "5s",
      rateLimitPreset: "250ms",
      cacheTtlPreset: "15m",
    });
    mkdirSync(join(env.XDG_STATE_HOME, "scrynet"), { recursive: true });
    writeFileSync(
      join(env.XDG_STATE_HOME, "scrynet", "settings.json"),
      JSON.stringify({ headless: true, timeoutPreset: "30s" }),
    );
    expect(loadSettings(env, "/home/u", config)).toMatchObject({
      headless: true,
      mirror: false,
      timeoutPreset: "30s",
      rateLimitPreset: "250ms",
      cacheTtlPreset: "15m",
    });
  });

  it("saves validated full settings with 0600 permissions and normalizes startPage", () => {
    const env = { XDG_STATE_HOME: mkdtempSync(join(tmpdir(), "scrynet-settings-save-")) };
    saveSettings(
      {
        ...defaultSettings(),
        theme: "ansi",
        lineWidth: "full",
        reducedMotion: true,
        images: "off",
        restoreSession: false,
        startPage: "example.com/start",
        searchEngine: "google",
        headless: false,
        mirror: false,
        timeoutPreset: "5s",
        rateLimitPreset: "250ms",
        cacheTtlPreset: "off",
      },
      env,
      "/home/u",
    );
    const file = join(env.XDG_STATE_HOME, "scrynet", "settings.json");
    const raw = JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
    expect(raw).toMatchObject({
      theme: "ansi",
      lineWidth: "full",
      reducedMotion: true,
      images: "off",
      restoreSession: false,
      startPage: "https://example.com/start",
      searchEngine: "google",
      headless: false,
      mirror: false,
      timeoutPreset: "5s",
      rateLimitPreset: "250ms",
      cacheTtlPreset: "off",
    });
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(loadSettings(env, "/home/u")).toMatchObject({ lineWidth: "full", images: "off" });
  });

  it("falls back field-by-field on invalid settings data", () => {
    const env = { XDG_STATE_HOME: mkdtempSync(join(tmpdir(), "scrynet-settings-invalid-")) };
    mkdirSync(join(env.XDG_STATE_HOME, "scrynet"), { recursive: true });
    writeFileSync(
      join(env.XDG_STATE_HOME, "scrynet", "settings.json"),
      JSON.stringify({
        theme: "neon",
        lineWidth: 99,
        reducedMotion: "yes",
        images: "blink",
        searchEngine: "bing",
        timeoutPreset: "99s",
      }),
    );
    expect(loadSettings(env, "/home/u")).toMatchObject({
      theme: "mono",
      lineWidth: 88,
      reducedMotion: false,
      images: "auto",
      searchEngine: "duckduckgo",
      timeoutPreset: "15s",
    });
  });

  it("derives effective network config from presets", () => {
    const base = parseConfig({ fetch: { timeoutMs: 1234 }, headless: { enabled: true } });
    const settings = {
      ...defaultSettings(base),
      headless: false,
      mirror: false,
      timeoutPreset: "30s" as const,
      rateLimitPreset: "off" as const,
      cacheTtlPreset: "24h" as const,
    };
    const effective = effectiveConfig(base, settings);
    expect(effective.headless.enabled).toBe(false);
    expect(effective.mirror.enabled).toBe(false);
    expect(effective.fetch).toMatchObject({
      timeoutMs: 30000,
      rateLimitPerHostMs: 0,
      cacheTtlSeconds: 86400,
    });
  });

  it("clears state files with the data helpers", () => {
    const env = { XDG_STATE_HOME: mkdtempSync(join(tmpdir(), "scrynet-settings-clear-")) };
    saveHistory([{ url: "https://ex.com", title: "Ex", visitedAt: 1 }], env, "/home/u");
    saveBookmarks([{ url: "https://ex.com", title: "Ex" }], env, "/home/u");
    saveSession({ tabs: [], active: 0 }, env, "/home/u");
    saveSettings(defaultSettings(), env, "/home/u");
    clearHistory(env, "/home/u");
    clearBookmarks(env, "/home/u");
    clearSession(env, "/home/u");
    clearSettings(env, "/home/u");
    for (const file of ["history.json", "bookmarks.json", "session.json", "settings.json"]) {
      expect(existsSync(join(env.XDG_STATE_HOME, "scrynet", file))).toBe(false);
    }
  });
});
