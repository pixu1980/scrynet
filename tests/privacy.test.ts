import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { defaultConfig, parseConfig } from "../src/config/config.js";
import type { ExtractedPage } from "../src/extract/readability.js";
import { pruneCache, readCache, writeCache } from "../src/fetch/cache.js";
import { fetchWithHeadless } from "../src/fetch/headless.js";
import { fetchPage } from "../src/fetch/http.js";
import { fetchImage } from "../src/fetch/image.js";
import { fetchWithMirror } from "../src/fetch/mirror.js";
import { assertPublicUrl, isPrivateHost } from "../src/fetch/ssrf.js";
import { runCli } from "../src/index.js";
import {
  defaultSettings,
  effectiveConfig,
  loadHistory,
  loadSession,
  loadSettings,
  saveHistory,
  saveSession,
  saveSettings,
} from "../src/state/state.js";
import { App } from "../src/tui/app.js";

function article(overrides: Partial<ExtractedPage> = {}): ExtractedPage {
  return {
    title: "Page",
    html: "<p>private page words</p>",
    text: "private page words",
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
      config: ReturnType<typeof defaultConfig>,
    ) => Promise<{ url: string; article: ExtractedPage; usedHeadless: boolean }>;
    fetchImageImpl?: (url: string, config: ReturnType<typeof defaultConfig>) => Promise<Uint8Array>;
  } = {},
) {
  const env = overrides.env ?? { XDG_STATE_HOME: mkdtempSync(join(tmpdir(), "scrynet-privacy-")) };
  const app = new App({
    config: overrides.config ?? defaultConfig(),
    env,
    home: "/home/u",
    width: 100,
    height: 24,
    protocol: "none",
    now: () => 1000,
    loadPageImpl:
      overrides.loadPageImpl ??
      (async (url) => ({ url, article: article({ title: `T ${url}` }), usedHeadless: false })),
    ...(overrides.fetchImageImpl === undefined ? {} : { fetchImageImpl: overrides.fetchImageImpl }),
  });
  return { app, env };
}

describe("private tabs", () => {
  it("opens a private tab that excludes history, session and cache flags", async () => {
    const env = { XDG_STATE_HOME: mkdtempSync(join(tmpdir(), "scrynet-private-")) };
    const configs: ReturnType<typeof defaultConfig>[] = [];
    const { app } = makeApp({
      env,
      loadPageImpl: async (url, config) => {
        configs.push(config);
        return { url, article: article({ title: "Secret" }), usedHeadless: false };
      },
    });
    await app.openUrl("https://ex.com/public");
    expect(loadHistory(env, "/home/u").map((entry) => entry.url)).toEqual([
      "https://ex.com/public",
    ]);
    app.handleKeys("P");
    expect(app.tabs).toHaveLength(2);
    expect(app.activeTab.private).toBe(true);
    expect(app.mode).toBe("address");
    app.handleKeys("\x1b");
    await app.openUrl("https://ex.com/private");
    expect(configs.at(-1)?.privateMode).toBe(true);
    expect(loadHistory(env, "/home/u").map((entry) => entry.url)).toEqual([
      "https://ex.com/public",
    ]);
    const session = loadSession(env, "/home/u");
    expect(session.tabs.some((tab) => tab.url === "https://ex.com/private")).toBe(false);
    expect(app.render().at(-1)?.text).toContain("private");
    app.handleKeys("w");
    expect(app.activeTab.private).toBe(false);
  });

  it("private fetch skips HTTP cache reads and writes", async () => {
    const env = { XDG_STATE_HOME: mkdtempSync(join(tmpdir(), "scrynet-private-cache-")) };
    const fetchImpl = vi.fn(
      async () => new Response("<html><body><p>hello</p></body></html>", { status: 200 }),
    ) as unknown as typeof fetch;
    const config = { ...defaultConfig(), privateMode: true };
    await fetchPage("https://ex.com/a", config, { fetchImpl, env, home: "/home/u" });
    expect(existsSync(join(env.XDG_STATE_HOME, "scrynet", "cache"))).toBe(false);
    await fetchPage("https://ex.com/a", defaultConfig(), { fetchImpl, env, home: "/home/u" });
    expect(readCache(join(env.XDG_STATE_HOME, "scrynet"), "https://ex.com/a", 3600)).not.toBeNull();
    await fetchPage(
      "https://ex.com/a",
      { ...defaultConfig(), privateMode: true },
      { fetchImpl, env, home: "/home/u" },
    );
    expect(fetchImpl).toHaveBeenCalledTimes(3);
    expect(readCache(join(env.XDG_STATE_HOME, "scrynet"), "https://ex.com/a", 3600)).not.toBeNull();
  });

  it("clear-on-exit settings clear cache, history and session at CLI exit", async () => {
    const env = { XDG_STATE_HOME: mkdtempSync(join(tmpdir(), "scrynet-exit-")) };
    saveSettings(
      {
        ...defaultSettings(),
        restoreSession: false,
        startPage: "blank",
        clearCacheOnExit: true,
        clearHistoryOnExit: true,
        clearSessionOnExit: true,
      },
      env,
      "/home/u",
    );
    saveHistory([{ url: "https://ex.com/a", title: "A", visitedAt: 1 }], env, "/home/u");
    saveSession(
      {
        tabs: [
          {
            url: "https://ex.com/a",
            title: "A",
            history: ["https://ex.com/a"],
            historyIndex: 0,
            scroll: 0,
          },
        ],
        active: 0,
      },
      env,
      "/home/u",
    );
    const cacheDir = join(env.XDG_STATE_HOME, "scrynet", "cache");
    mkdirSync(cacheDir, { recursive: true });
    writeFileSync(join(cacheDir, "old.json"), "{}");
    const startupClock = { value: 0 };
    const code = await runCli([], {
      env,
      home: "/home/u",
      isTTY: true,
      write: () => {},
      writeError: () => {},
      startupOutput: { isTTY: true, columns: 80, write: () => {} },
      now: () => startupClock.value,
      sleep: async (ms) => {
        startupClock.value += ms;
      },
      runTerminalImpl: async () => {},
    });
    expect(code).toBe(0);
    expect(existsSync(cacheDir)).toBe(false);
    expect(existsSync(join(env.XDG_STATE_HOME, "scrynet", "history.json"))).toBe(false);
    expect(existsSync(join(env.XDG_STATE_HOME, "scrynet", "session.json"))).toBe(false);
  });
});

describe("per-site overrides and mirror consent", () => {
  it("defaults mirror to off and applies site overrides by hostname", () => {
    expect(defaultConfig().mirror.enabled).toBe(false);
    const base = parseConfig({
      sites: {
        "Example.COM": { headless: false, mirror: true, images: "off", trackerStripping: false },
      },
    });
    expect(base.sites["example.com"]).toEqual({
      headless: false,
      mirror: true,
      images: "off",
      trackerStripping: false,
    });
    const settings = {
      ...defaultSettings(base),
      mirror: false,
      images: "auto" as const,
    };
    const effective = effectiveConfig(base, settings, "https://example.com/page?utm_source=x");
    expect(effective.headless.enabled).toBe(false);
    expect(effective.mirror.enabled).toBe(true);
    expect(effective.images).toBe("off");
    expect(effective.trackingParams).toEqual([]);
  });

  it("settings siteOverrides persist and App applies site config and images off", async () => {
    const env = { XDG_STATE_HOME: mkdtempSync(join(tmpdir(), "scrynet-sites-")) };
    saveSettings(
      {
        ...defaultSettings(),
        siteOverrides: { "images.example": { images: "off", trackerStripping: false } },
      },
      env,
      "/home/u",
    );
    expect(loadSettings(env, "/home/u").siteOverrides).toEqual({
      "images.example": { images: "off", trackerStripping: false },
    });
    const loads: Array<{ url: string; config: ReturnType<typeof defaultConfig> }> = [];
    const fetchImage = vi.fn(async () => new Uint8Array([1]));
    const { app } = makeApp({
      env,
      fetchImageImpl: fetchImage,
      loadPageImpl: async (url, config) => {
        loads.push({ url, config });
        return {
          url,
          article: article({
            html: '<p>pic</p><img src="https://cdn.example/i.png" alt="pic">',
            images: [{ index: 1, alt: "pic", url: "https://cdn.example/i.png" }],
          }),
          usedHeadless: false,
        };
      },
    });
    await app.openUrl("https://images.example/page?utm_source=x");
    expect(loads[0]?.config.images).toBe("off");
    expect(loads[0]?.config.trackingParams).toEqual([]);
    expect(loads[0]?.url).toContain("utm_source=x");
    expect(fetchImage).not.toHaveBeenCalled();
  });
});

describe("cache limits and SSRF hardening", () => {
  it("prunes cache by TTL and LRU entry/byte limits", () => {
    const root = mkdtempSync(join(tmpdir(), "scrynet-cache-lru-"));
    const entry = (url: string, fetchedAt: number, body = "body") => ({
      url,
      status: 200,
      contentType: "text/html",
      body,
      fetchedAt,
    });
    writeCache(root, entry("https://ex.com/1", 1000), 3600, { maxEntries: 2, maxBytes: 10000 });
    writeCache(root, entry("https://ex.com/2", 2000), 3600, { maxEntries: 2, maxBytes: 10000 });
    writeCache(root, entry("https://ex.com/3", 3000), 3600, { maxEntries: 2, maxBytes: 10000 });
    expect(readCache(root, "https://ex.com/1", 3600, () => 3000)).toBeNull();
    expect(readCache(root, "https://ex.com/2", 3600, () => 3000)).not.toBeNull();
    expect(readCache(root, "https://ex.com/3", 3600, () => 3000)).not.toBeNull();
    writeCache(root, entry("https://ex.com/4", 4000, "x".repeat(5000)), 3600, {
      maxEntries: 10,
      maxBytes: 5100,
    });
    expect(readCache(root, "https://ex.com/3", 3600, () => 4000)).toBeNull();
    expect(readCache(root, "https://ex.com/4", 3600, () => 4000)).not.toBeNull();
    pruneCache(root, { maxEntries: 1 }, 0, () => 4000);
    expect(readCache(root, "https://ex.com/4", 3600, () => 4000)).not.toBeNull();
    expect(readCache(root, "https://ex.com/2", 3600, () => 4000)).toBeNull();
  });

  it("blocks private literal and DNS-resolved hosts for page, image, headless and mirror", async () => {
    expect(isPrivateHost("127.0.0.1")).toBe(true);
    await expect(assertPublicUrl("http://127.0.0.1/a", { label: "page" })).rejects.toThrow(
      /private host/,
    );
    await expect(
      assertPublicUrl("https://internal.example/a", {
        label: "page",
        resolveHost: async () => ["10.0.0.5"],
      }),
    ).rejects.toThrow(/private host/);
    const fetchImpl = vi.fn(async () => new Response("ok")) as unknown as typeof fetch;
    await expect(fetchPage("http://localhost/a", defaultConfig(), { fetchImpl })).rejects.toThrow(
      /private host/,
    );
    await expect(
      fetchPage("https://internal.example/a", defaultConfig(), {
        fetchImpl,
        resolveHost: async () => ["192.168.1.4"],
      }),
    ).rejects.toThrow(/private host/);
    expect(fetchImpl).not.toHaveBeenCalled();
    await expect(
      fetchImage("http://127.0.0.1/a.png", defaultConfig(), { fetchImpl }),
    ).rejects.toThrow(/private host/);
    await expect(
      fetchImage("https://cdn.example/a.png", defaultConfig(), {
        fetchImpl,
        resolveHost: async () => ["169.254.1.1"],
      }),
    ).rejects.toThrow(/private host/);
    const launch = vi.fn();
    await expect(
      fetchWithHeadless("http://127.0.0.1/a", defaultConfig(), { launch }),
    ).rejects.toThrow(/private host/);
    expect(launch).not.toHaveBeenCalled();
    await expect(
      fetchWithMirror("http://127.0.0.1/a", defaultConfig(), { fetchImpl }),
    ).rejects.toThrow(/private host/);
  });
});
