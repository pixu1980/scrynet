import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { defaultConfig, parseConfig } from "../src/config/config.js";
import type { ExtractedPage } from "../src/extract/readability.js";
import {
  appendHistory,
  bookmarkFolders,
  defaultSettings,
  deleteBookmark,
  exportBookmarksHtml,
  exportBookmarksJson,
  filterBookmarks,
  filterHistory,
  loadHistory,
  loadSettings,
  mergeBookmarks,
  moveBookmark,
  parseBookmarksHtml,
  parseBookmarksJson,
  renameBookmark,
  saveBookmarks,
  saveHistory,
  saveSettings,
} from "../src/state/state.js";
import { App } from "../src/tui/app.js";
import { actionForKey, resolveKeymap, validateKeymap } from "../src/tui/keymap.js";
import { parseKeys } from "../src/tui/keys.js";
import { buildStartPage, isStartUrl } from "../src/tui/start.js";
import { addressSuggestions } from "../src/tui/suggestions.js";

function article(overrides: Partial<ExtractedPage> = {}): ExtractedPage {
  return {
    title: "Page",
    html: "<p>hello content words here</p>",
    text: "hello content words here",
    links: [],
    images: [],
    ...overrides,
  };
}

function makeApp(
  overrides: {
    env?: NodeJS.ProcessEnv & { XDG_STATE_HOME: string };
    config?: ReturnType<typeof defaultConfig>;
    loadPageImpl?: (
      url: string,
    ) => Promise<{ url: string; article: ExtractedPage; usedHeadless: boolean }>;
    opener?: (url: string) => void | Promise<void>;
    width?: number;
  } = {},
) {
  const env = overrides.env ?? { XDG_STATE_HOME: mkdtempSync(join(tmpdir(), "scrynet-nav-")) };
  const clipboard = vi.fn();
  const opener = overrides.opener ?? vi.fn();
  const app = new App({
    config: overrides.config ?? defaultConfig(),
    env,
    home: "/home/u",
    width: overrides.width ?? 120,
    height: 24,
    protocol: "none",
    now: () => 1000,
    clipboard,
    opener,
    loadPageImpl:
      overrides.loadPageImpl ??
      (async (url) => ({ url, article: article({ title: `T ${url}` }), usedHeadless: false })),
  });
  return { app, env, clipboard, opener };
}

describe("keymap validation and key parsing", () => {
  it("parses Ctrl-K and Ctrl-F", () => {
    expect(parseKeys("\x0b")).toEqual([{ name: "ctrl-k" }]);
    expect(parseKeys("\x06")).toEqual([{ name: "ctrl-f" }]);
  });

  it("validates config overrides and rejects unknown actions or duplicate keys", () => {
    expect(parseConfig({ keymap: { palette: "ctrl-k", quit: "x" } }).keymap).toEqual({
      palette: "ctrl-k",
      quit: "x",
    });
    expect(() => parseConfig({ keymap: { nope: "x" } })).toThrow(/Invalid keymap action/);
    expect(() => parseConfig({ keymap: { quit: "o" } })).toThrow(/Duplicate keymap/);
    expect(() => validateKeymap({ quit: "not-a-key" })).toThrow(/Invalid keymap binding/);
  });

  it("resolves action overrides and drops invalid persisted settings keymap entries", () => {
    const keymap = resolveKeymap({ quit: "x" });
    expect(actionForKey({ name: "char", char: "x" }, keymap)).toBe("quit");
    expect(actionForKey({ name: "char", char: "q" }, keymap)).toBeNull();
    const env = { XDG_STATE_HOME: mkdtempSync(join(tmpdir(), "scrynet-keymap-")) };
    saveSettings({ ...defaultSettings(), keymap: { quit: "x", nope: "z" } }, env, "/home/u");
    expect(loadSettings(env, "/home/u").keymap).toEqual({ quit: "x" });
  });
});

describe("address suggestions and start page", () => {
  it("combines bookmarks and history suggestions matching the input", () => {
    const bookmarks = [{ url: "https://ex.com/a", title: "Alpha" }];
    const history = appendHistory([], {
      url: "https://ex.com/abc",
      title: "Alpha history",
      visitedAt: 1,
    });
    const suggestions = addressSuggestions("alpha", bookmarks, history);
    expect(suggestions.map((item) => item.url)).toEqual(["https://ex.com/a", "https://ex.com/abc"]);
    expect(suggestions[0]?.kind).toBe("bookmark");
    expect(suggestions[1]?.kind).toBe("history");
  });

  it("builds a start page with favorites and most visited history", () => {
    const bookmarks = [{ url: "https://ex.com/fav", title: "Favorite" }];
    const history = [
      { url: "https://ex.com/a", title: "A", visitedAt: 1 },
      { url: "https://ex.com/b", title: "B", visitedAt: 2 },
      { url: "https://ex.com/a", title: "A", visitedAt: 3 },
    ];
    const page = buildStartPage(bookmarks, history);
    expect(page.markdown).toContain("## Favorites");
    expect(page.markdown).toContain("Favorite");
    expect(page.markdown).toContain("## Most visited");
    expect(page.markdown).toContain("2 visits");
    expect(page.links.some((link) => link.url === "https://ex.com/fav")).toBe(true);
    expect(isStartUrl("scrynet://start")).toBe(true);
    expect(isStartUrl("about:start")).toBe(true);
    expect(isStartUrl("https://ex.com")).toBe(false);
  });

  it("opens the internal start page without network and uses it for startPage=start", async () => {
    const loads: string[] = [];
    const env = { XDG_STATE_HOME: mkdtempSync(join(tmpdir(), "scrynet-startpage-")) };
    saveSettings({ ...defaultSettings(), startPage: "start" }, env, "/home/u");
    saveBookmarks([{ url: "https://ex.com/fav", title: "Favorite" }], env, "/home/u");
    saveHistory([{ url: "https://ex.com/a", title: "A", visitedAt: 1 }], env, "/home/u");
    const { app } = makeApp({
      env,
      loadPageImpl: async (url) => {
        loads.push(url);
        return { url, article: article(), usedHeadless: false };
      },
    });
    await app.openUrl("scrynet://start");
    expect(loads).toEqual([]);
    expect(app.activeTab.url).toBe("scrynet://start");
    expect(app.activeTab.title).toBe("Start");
    expect(app.activeTab.markdown).toContain("Favorite");
    expect(app.activeTab.links.some((link) => link.url === "https://ex.com/fav")).toBe(true);
    app.handleKeys("t");
    await app.settle();
    expect(loads).toEqual([]);
    expect(app.activeTab.url).toBe("scrynet://start");
  });
});

describe("bookmark and history management", () => {
  it("supports folders, rename, move, delete, filter, and JSON/HTML import/export", () => {
    let bookmarks = [{ url: "https://ex.com/a", title: "A" }];
    bookmarks = moveBookmark(bookmarks, "https://ex.com/a", "Reading");
    expect(bookmarkFolders(bookmarks)).toEqual(["Reading"]);
    expect(filterBookmarks(bookmarks, "a", "Reading")).toHaveLength(1);
    bookmarks = renameBookmark(bookmarks, "https://ex.com/a", "Alpha");
    expect(bookmarks[0]?.title).toBe("Alpha");
    bookmarks = mergeBookmarks(bookmarks, [
      { url: "https://ex.com/b", title: "B", folder: "News" },
    ]);
    const json = exportBookmarksJson(bookmarks);
    expect(parseBookmarksJson(json)).toEqual(bookmarks);
    const html = exportBookmarksHtml(bookmarks);
    expect(html).toContain("<!DOCTYPE NETSCAPE-Bookmark-file-1>");
    const parsedHtml = parseBookmarksHtml(html);
    expect(
      parsedHtml.some(
        (bookmark) => bookmark.url === "https://ex.com/a" && bookmark.folder === "Reading",
      ),
    ).toBe(true);
    expect(
      parsedHtml.some(
        (bookmark) => bookmark.url === "https://ex.com/b" && bookmark.folder === "News",
      ),
    ).toBe(true);
    expect(deleteBookmark(bookmarks, "https://ex.com/a")).toHaveLength(1);
    const entries = [
      { url: "https://ex.com/a", title: "Alpha", visitedAt: 1 },
      { url: "https://ex.com/b", title: "Beta", visitedAt: 2 },
    ];
    expect(filterHistory(entries, "beta").map((entry) => entry.url)).toEqual(["https://ex.com/b"]);
  });
});

describe("command palette, address suggestions, find bar and link actions", () => {
  it("opens Ctrl-K palette, filters actions and changes theme", async () => {
    const { app } = makeApp();
    await app.openUrl("https://ex.com/a");
    app.handleKeys("\x0b");
    expect(app.mode).toBe("palette");
    expect(app.render().some((row) => row.text.includes("Open URL"))).toBe(true);
    app.handleKeys("theme: ansi\r");
    expect(app.mode).toBe("normal");
    expect(app.settings.theme).toBe("ansi");
  });

  it("palette lists history/bookmarks and runs data clear actions", async () => {
    const env = { XDG_STATE_HOME: mkdtempSync(join(tmpdir(), "scrynet-palette-")) };
    saveBookmarks([{ url: "https://ex.com/fav", title: "Favorite" }], env, "/home/u");
    const { app } = makeApp({ env });
    await app.openUrl("https://ex.com/a");
    app.handleKeys("\x0b");
    app.handleKeys("favorite");
    expect(app.render().some((row) => row.text.includes("Bookmark: Favorite"))).toBe(true);
    app.handleKeys("\x1b");
    app.handleKeys("\x0bclear history\r");
    expect(loadHistory(env, "/home/u")).toEqual([]);
    expect(app.status).toContain("History cleared");
  });

  it("address suggestions respond to typing, arrows, Tab and Enter", async () => {
    const env = { XDG_STATE_HOME: mkdtempSync(join(tmpdir(), "scrynet-suggest-")) };
    saveBookmarks([{ url: "https://ex.com/alpha", title: "Alpha" }], env, "/home/u");
    saveHistory([{ url: "https://ex.com/alpine", title: "Alpine", visitedAt: 1 }], env, "/home/u");
    const loads: string[] = [];
    const { app } = makeApp({
      env,
      loadPageImpl: async (url) => {
        loads.push(url);
        return { url, article: article(), usedHeadless: false };
      },
    });
    app.handleKeys("oalp");
    expect(app.render().some((row) => row.text.includes("Alpha"))).toBe(true);
    app.handleKeys("\x1b[B");
    app.handleKeys("\t");
    expect(app.input).toBe("https://ex.com/alpine");
    app.handleKeys("\r");
    await app.settle();
    expect(loads).toContain("https://ex.com/alpine");
  });

  it("find bar updates live, shows counter and wraps n/N", async () => {
    const { app } = makeApp({
      width: 120,
      loadPageImpl: async (url) => ({
        url,
        article: article({
          html: "<p>content one</p><p>content two</p>",
          text: "content one content two",
        }),
        usedHeadless: false,
      }),
    });
    await app.openUrl("https://ex.com/a");
    app.handleKeys("/content");
    expect(app.mode).toBe("search");
    expect(app.activeTab.matches.length).toBeGreaterThan(0);
    expect(app.status).toContain("(1/");
    app.handleKeys("\r");
    expect(app.mode).toBe("normal");
    const first = app.activeTab.matchIndex;
    app.handleKeys("n");
    expect(app.activeTab.matchIndex).not.toBe(first);
    app.handleKeys("N");
    expect(app.activeTab.matchIndex).toBe(first);
  });

  it("copies focused link URL and opens it with the injectable opener", async () => {
    const opener = vi.fn();
    const { app, clipboard } = makeApp({
      opener,
      loadPageImpl: async (url) => ({
        url,
        article: article({
          html: '<p>link <a href="https://ex.com/next">next</a></p>',
          links: [{ index: 1, text: "next", url: "https://ex.com/next" }],
        }),
        usedHeadless: false,
      }),
    });
    await app.openUrl("https://ex.com/a");
    app.handleKeys("\t");
    expect(app.linkPreview).toBe("https://ex.com/next");
    expect(app.render().at(-1)?.text).toContain("https://ex.com/next");
    app.handleKeys("y");
    expect(clipboard).toHaveBeenCalledWith("https://ex.com/next");
    app.handleKeys("O");
    await Promise.resolve();
    expect(opener).toHaveBeenCalledWith("https://ex.com/next");
  });

  it("supports custom keymap override from config/settings", async () => {
    const env = { XDG_STATE_HOME: mkdtempSync(join(tmpdir(), "scrynet-custom-key-")) };
    saveSettings({ ...defaultSettings(), keymap: { quit: "x" } }, env, "/home/u");
    const { app } = makeApp({ env });
    app.handleKeys("x");
    expect(app.quit).toBe(true);
  });
});
