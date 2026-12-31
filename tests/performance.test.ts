import { existsSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { defaultConfig, parseConfig } from "../src/config/config.js";
import type { ExtractedPage } from "../src/extract/readability.js";
import { clearCache, invalidateCache, readCache, writeCache } from "../src/fetch/cache.js";
import { fetchImage } from "../src/fetch/image.js";
import {
  clearImageCache,
  pruneImageCache,
  readImageCache,
  writeImageCache,
} from "../src/fetch/imageCache.js";
import { IMAGE_ROWS } from "../src/render/document.js";
import { encodePng } from "../src/render/images.js";
import { App } from "../src/tui/app.js";

function article(overrides: Partial<ExtractedPage> = {}): ExtractedPage {
  return {
    title: "Page",
    html: "<p>hello</p>",
    text: "hello",
    links: [],
    images: [],
    ...overrides,
  };
}

function makeApp(options: {
  env?: NodeJS.ProcessEnv & { XDG_STATE_HOME: string };
  config?: ReturnType<typeof defaultConfig>;
  fetchImageImpl?: (url: string, config: ReturnType<typeof defaultConfig>) => Promise<Uint8Array>;
  loadPageImpl?: (
    url: string,
  ) => Promise<{ url: string; article: ExtractedPage; usedHeadless: boolean }>;
  protocol?: "kitty" | "none";
}) {
  const env = options.env ?? { XDG_STATE_HOME: mkdtempSync(join(tmpdir(), "scrynet-perf-")) };
  const app = new App({
    config: options.config ?? defaultConfig(),
    env,
    home: "/home/u",
    width: 100,
    height: 30,
    protocol: options.protocol ?? "none",
    now: () => 1000,
    ...(options.fetchImageImpl === undefined ? {} : { fetchImageImpl: options.fetchImageImpl }),
    loadPageImpl:
      options.loadPageImpl ??
      (async (url) => ({
        url,
        article: article({
          html: '<p>pic</p><img src="https://ex.com/i.png" alt="pic">',
          images: [{ index: 1, alt: "pic", url: "https://ex.com/i.png" }],
        }),
        usedHeadless: false,
      })),
  });
  return { app, env };
}

function fastPng(): Uint8Array {
  const rgba = new Uint8Array(64 * 64 * 4);
  for (let i = 0; i < 64 * 64; i += 1) {
    rgba[i * 4] = 200;
    rgba[i * 4 + 1] = 50;
    rgba[i * 4 + 2] = 50;
    rgba[i * 4 + 3] = 255;
  }
  return encodePng(rgba, 64, 64);
}
const FAST_PNG = fastPng();

describe("image prefetch deadline and pool", () => {
  it("stops waiting at the deadline, reserves stable placeholder height and ignores late images", async () => {
    const slow = Promise.withResolvers<Uint8Array>();
    const config = parseConfig({
      fetch: { imagePrefetchTimeoutMs: 100, imagePrefetchConcurrency: 2 },
    });
    const fetchImageImpl = vi.fn((url: string) => {
      if (url.endsWith("slow.png")) {
        return slow.promise;
      }
      return Promise.resolve(FAST_PNG);
    });
    const { app } = makeApp({
      config,
      fetchImageImpl,
      protocol: "kitty",
      loadPageImpl: async (url) => ({
        url,
        article: article({
          title: "Slow",
          html: '<p>start</p><img src="https://ex.com/slow.png" alt="slow"><p>middle</p><img src="https://ex.com/fast.png" alt="fast">',
          images: [
            { index: 1, alt: "slow", url: "https://ex.com/slow.png" },
            { index: 2, alt: "fast", url: "https://ex.com/fast.png" },
          ],
        }),
        usedHeadless: false,
      }),
    });
    const started = Date.now();
    await app.openUrl("https://ex.com/a");
    expect(Date.now() - started).toBeLessThan(1000);
    const before = app.activeTab.doc.map((line) => line.text);
    const slowDocIndex = app.activeTab.doc.findIndex((line) => line.text.includes("[image: slow]"));
    expect(slowDocIndex).toBeGreaterThanOrEqual(0);
    // Timed-out image reserves IMAGE_ROWS placeholder height for stable layout.
    expect(
      app.activeTab.doc
        .slice(slowDocIndex, slowDocIndex + IMAGE_ROWS)
        .every((line) => line.text === "" || line.text.includes("[image: slow]")),
    ).toBe(true);
    expect(app.activeTab.doc.some((line) => line.sideImage?.image.url.endsWith("fast.png"))).toBe(
      true,
    );
    // Upload queue only contains the fast image.
    const uploads = app.drainImageUploads();
    expect(uploads).toContain("\x1b_Ga=t");
    expect(uploads.split("\x1b_Ga=t").length - 1).toBe(1);
    // Late completion must not shift layout or queue another upload.
    slow.resolve(FAST_PNG);
    await app.settle();
    await Promise.resolve();
    expect(app.activeTab.doc.map((line) => line.text)).toEqual(before);
    expect(app.drainImageUploads()).toBe("");
  });

  it("bounds concurrency and max images prefetched", async () => {
    let active = 0;
    let maxActive = 0;
    const fetched: string[] = [];
    const config = parseConfig({
      fetch: {
        imagePrefetchTimeoutMs: 500,
        imagePrefetchConcurrency: 2,
        imagePrefetchMaxImages: 3,
      },
    });
    const urls = [0, 1, 2, 3, 4].map((index) => `https://ex.com/i${index}.png`);
    const { app } = makeApp({
      config,
      protocol: "kitty",
      fetchImageImpl: async (url) => {
        fetched.push(url);
        active += 1;
        maxActive = Math.max(maxActive, active);
        await new Promise((resolve) => setTimeout(resolve, 10));
        active -= 1;
        return FAST_PNG;
      },
      loadPageImpl: async (url) => ({
        url,
        article: article({
          title: "Many",
          html: `<p>${urls.map((src) => `<img src="${src}" alt="i">`).join("")}</p>`,
          images: urls.map((src, index) => ({ index: index + 1, alt: `i${index}`, url: src })),
        }),
        usedHeadless: false,
      }),
    });
    await app.openUrl("https://ex.com/many");
    expect(fetched).toHaveLength(3);
    expect(maxActive).toBeLessThanOrEqual(2);
  });
});

describe("image disk cache and HTTP cache invalidation", () => {
  it("caches images with TTL/LRU limits and skips cache in private mode", async () => {
    const env = { XDG_STATE_HOME: mkdtempSync(join(tmpdir(), "scrynet-image-cache-")) };
    const fetchImpl = vi.fn(
      async () =>
        new Response(new Uint8Array([1, 2, 3]), {
          status: 200,
          headers: { "content-type": "image/png" },
        }),
    ) as unknown as typeof fetch;
    const config = {
      ...defaultConfig(),
      fetch: { ...defaultConfig().fetch, cacheTtlSeconds: 3600 },
    };
    const first = await fetchImage("https://ex.com/a.png", config, {
      fetchImpl,
      env,
      home: "/home/u",
      now: () => 1000,
    });
    expect(Array.from(first)).toEqual([1, 2, 3]);
    const second = await fetchImage("https://ex.com/a.png", config, {
      fetchImpl,
      env,
      home: "/home/u",
      now: () => 2000,
    });
    expect(Array.from(second)).toEqual([1, 2, 3]);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    await fetchImage(
      "https://ex.com/a.png",
      { ...config, privateMode: true },
      {
        fetchImpl,
        env,
        home: "/home/u",
        now: () => 3000,
      },
    );
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    const stateDir = join(env.XDG_STATE_HOME, "scrynet");
    expect(readImageCache(stateDir, "https://ex.com/a.png", 3600, () => 4000)).not.toBeNull();
    // LRU entry quota.
    for (let i = 0; i < 3; i += 1) {
      writeImageCache(
        stateDir,
        `https://ex.com/${i}.png`,
        new Uint8Array([i, i, i]),
        3600,
        { maxEntries: 2, maxBytes: 100000 },
        () => 5000 + i,
      );
    }
    expect(readImageCache(stateDir, "https://ex.com/a.png", 3600, () => 6000)).toBeNull();
    expect(readImageCache(stateDir, "https://ex.com/1.png", 3600, () => 6000)).not.toBeNull();
    pruneImageCache(stateDir, { maxEntries: 1 }, 3600, () => 6000);
    expect(readImageCache(stateDir, "https://ex.com/1.png", 3600, () => 6000)).toBeNull();
    expect(readImageCache(stateDir, "https://ex.com/2.png", 3600, () => 6000)).not.toBeNull();
    clearCache(stateDir);
    expect(readImageCache(stateDir, "https://ex.com/2.png", 3600, () => 6000)).toBeNull();
    clearImageCache(stateDir);
  });

  it("invalidates expired HTTP cache entries and supports explicit invalidation", () => {
    const root = mkdtempSync(join(tmpdir(), "scrynet-http-cache-"));
    writeCache(
      root,
      {
        url: "https://ex.com/a",
        status: 200,
        contentType: "text/html",
        body: "a",
        fetchedAt: 1000,
      },
      10,
    );
    expect(readCache(root, "https://ex.com/a", 10, () => 5000)).not.toBeNull();
    expect(readCache(root, "https://ex.com/a", 10, () => 20000)).toBeNull();
    expect(readCache(root, "https://ex.com/a", 10, () => 5000)).toBeNull();
    writeCache(
      root,
      {
        url: "https://ex.com/b",
        status: 200,
        contentType: "text/html",
        body: "b",
        fetchedAt: 1000,
      },
      10,
    );
    invalidateCache(root, "https://ex.com/b");
    expect(readCache(root, "https://ex.com/b", 10, () => 5000)).toBeNull();
    expect(existsSync(join(root, "cache"))).toBe(true);
  });
});
