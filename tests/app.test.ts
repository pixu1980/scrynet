import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { defaultConfig, parseConfig, type ScrynetConfig } from "../src/config/config.js";
import type { ExtractedPage } from "../src/extract/readability.js";
import type { LoadedPage } from "../src/fetch/pipeline.js";
import type { ImageProtocol } from "../src/render/images.js";
import { encodePng } from "../src/render/images.js";
import {
  defaultSettings,
  loadBookmarks,
  loadHistory,
  loadSession,
  saveSession,
  saveSettings,
} from "../src/state/state.js";
import { App } from "../src/tui/app.js";
import { runTerminal } from "../src/tui/terminal.js";

function testPng(width = 64, height = 64): Uint8Array {
  const rgba = new Uint8Array(width * height * 4);
  for (let i = 0; i < width * height; i += 1) {
    rgba[i * 4] = 220;
    rgba[i * 4 + 1] = 40;
    rgba[i * 4 + 2] = 40;
    rgba[i * 4 + 3] = 255;
  }
  return encodePng(rgba, width, height);
}

function article(overrides: Partial<ExtractedPage> = {}): ExtractedPage {
  return {
    title: "Test Page",
    html: `<p>${"content words ".repeat(80)}</p>`,
    text: "content words ".repeat(80),
    links: [{ index: 1, text: "next", url: "https://ex.com/next" }],
    images: [],
    ...overrides,
  };
}

function makeApp(
  overrides: {
    loadPageImpl?: (url: string, config: unknown) => Promise<LoadedPage>;
    fetchImageImpl?: (url: string, config: unknown) => Promise<Uint8Array>;
    protocol?: ImageProtocol;
    width?: number;
    height?: number;
    clipboard?: (text: string) => void;
    clipboardReader?: () => void;
    env?: NodeJS.ProcessEnv & { XDG_STATE_HOME: string };
    config?: ScrynetConfig;
  } = {},
) {
  const env = overrides.env ?? { XDG_STATE_HOME: mkdtempSync(join(tmpdir(), "scrynet-app-")) };
  const loadPageImpl =
    overrides.loadPageImpl ??
    (async (url: string): Promise<LoadedPage> => ({
      url,
      article: article(),
      usedHeadless: false,
    }));
  const writeExport = vi.fn((_markdown: string, title: string) => `/tmp/${title}.md`);
  const app = new App({
    config: overrides.config ?? defaultConfig(),
    env,
    home: "/home/u",
    width: overrides.width ?? 80,
    height: overrides.height ?? 20,
    loadPageImpl,
    ...(overrides.fetchImageImpl === undefined ? {} : { fetchImageImpl: overrides.fetchImageImpl }),
    protocol: overrides.protocol ?? "none",
    now: () => 1000,
    writeExport,
    ...(overrides.clipboard === undefined ? {} : { clipboard: overrides.clipboard }),
    ...(overrides.clipboardReader === undefined
      ? {}
      : { clipboardReader: overrides.clipboardReader }),
  });
  return { app, env, writeExport };
}

describe("App navigation and rendering", () => {
  it("starts with one blank tab in normal mode", () => {
    const { app } = makeApp();
    expect(app.mode).toBe("normal");
    expect(app.tabs).toHaveLength(1);
    expect(app.activeTab.url).toBe("");
    expect(app.render()).toHaveLength(20);
  });

  it("opens a URL through the address bar and renders clean content", async () => {
    const { app } = makeApp();
    app.handleKeys("oex.com/a?utm_source=x");
    expect(app.mode).toBe("address");
    expect(app.input).toBe("ex.com/a?utm_source=x");
    app.handleKeys("\r");
    await app.settle();
    expect(app.mode).toBe("normal");
    expect(app.activeTab.url).toBe("https://ex.com/a");
    const screen = app.render();
    expect(screen[0]?.text).toContain("https://ex.com/a");
    expect(screen.some((row) => row.text.includes("\x1b[1;4mTest Page"))).toBe(true);
  });

  it("renders markdown with ANSI styling and OSC 8 clickable links", async () => {
    const { app } = makeApp({
      loadPageImpl: async (url) => ({
        url,
        article: article({
          html: '<p>Hello <strong>bold</strong> and <a href="https://ex.com/next">next</a></p>',
          text: "Hello bold and next",
          links: [{ index: 1, text: "next", url: "https://ex.com/next" }],
        }),
        usedHeadless: false,
      }),
    });
    await app.openUrl("https://ex.com/a");
    const rows = app.render().map((row) => row.text);
    expect(rows.some((text) => text.includes("\x1b[1mbold\x1b[22m"))).toBe(true);
    expect(rows.some((text) => text.includes("\x1b]8;;https://ex.com/next\x1b\\"))).toBe(true);
    expect(rows.some((text) => text.includes("\x1b[4mnext\x1b[24m"))).toBe(true);
    expect(rows.some((text) => text.includes("[1]"))).toBe(false);
  });

  it("normalizes bare hosts before loading", async () => {
    const seen: string[] = [];
    const { app } = makeApp({
      loadPageImpl: async (url) => {
        seen.push(url);
        return { url, article: article(), usedHeadless: false };
      },
    });
    await app.openUrl("example.com/path");
    expect(seen[0]).toBe("https://example.com/path");
  });

  it("caps the reading width at 88 columns and pads content with a left margin", async () => {
    const { app } = makeApp({ width: 200 });
    await app.openUrl("https://ex.com/a");
    expect(app.activeTab.doc.length).toBeGreaterThan(0);
    for (const line of app.activeTab.doc) {
      expect(line.text.length).toBeLessThanOrEqual(88);
    }
    const rows = app.render();
    const heading = rows.slice(4).find((row) => row.text.includes("Test Page"));
    expect(heading?.text.startsWith("  ")).toBe(true);
    const status = rows[rows.length - 1];
    expect(status?.text).toMatch(/\d+%/);
    expect(rows[0]?.text).toContain("←");
    expect(rows[0]?.text).toContain("→");
    expect(rows[0]?.text).toContain("↻");
    expect(rows[0]?.text.startsWith("\x1b[7m")).toBe(false);
  });

  it("collects history and bookmarks in the XDG state dir", async () => {
    const { app, env } = makeApp();
    await app.openUrl("https://ex.com/a");
    expect(loadHistory(env, "/home/u").map((entry) => entry.url)).toEqual(["https://ex.com/a"]);
    app.handleKeys("m");
    expect(loadBookmarks(env, "/home/u")).toHaveLength(1);
    app.handleKeys("m");
    expect(loadBookmarks(env, "/home/u")).toHaveLength(0);
  });

  it("surfaces load errors in the status line without changing the tab", async () => {
    const { app } = makeApp({
      loadPageImpl: async () => {
        throw new Error("boom");
      },
    });
    await app.openUrl("https://ex.com/a");
    expect(app.activeTab.url).toBe("");
    expect(app.status).toContain("boom");
  });

  it("clamps scrolling and jumps to top and bottom", async () => {
    const { app } = makeApp({ height: 10 });
    await app.openUrl("https://ex.com/a");
    expect(app.activeTab.scroll).toBe(0);
    app.handleKeys("j");
    expect(app.activeTab.scroll).toBe(1);
    app.handleKeys("k");
    expect(app.activeTab.scroll).toBe(0);
    app.handleKeys("G");
    const max = app.activeTab.doc.length - (10 - 6);
    expect(app.activeTab.scroll).toBe(max);
    expect(max).toBeGreaterThan(0);
    app.handleKeys("g");
    expect(app.activeTab.scroll).toBe(0);
    app.handleKeys("\x1b[6~");
    expect(app.activeTab.scroll).toBeGreaterThan(0);
  });

  it("returns to the previous page and forward again", async () => {
    const { app } = makeApp({
      loadPageImpl: async (url) => ({
        url,
        article: article({ title: `Title ${url}` }),
        usedHeadless: false,
      }),
    });
    await app.openUrl("https://ex.com/a");
    await app.openUrl("https://ex.com/b");
    expect(app.activeTab.url).toBe("https://ex.com/b");
    app.handleKeys("b");
    await app.settle();
    expect(app.activeTab.url).toBe("https://ex.com/a");
    app.handleKeys("f");
    await app.settle();
    expect(app.activeTab.url).toBe("https://ex.com/b");
    app.handleKeys("f");
    await app.settle();
    expect(app.activeTab.url).toBe("https://ex.com/b");
  });

  it("follows a numbered link", async () => {
    const { app } = makeApp({
      loadPageImpl: async (url) => ({
        url,
        article: article({ title: `T ${url}` }),
        usedHeadless: false,
      }),
    });
    await app.openUrl("https://ex.com/a");
    app.handleKeys("1");
    await app.settle();
    expect(app.activeTab.url).toBe("https://ex.com/next");
  });

  it("searches in page and cycles matches", async () => {
    const { app } = makeApp();
    await app.openUrl("https://ex.com/a");
    app.handleKeys("/content");
    expect(app.mode).toBe("search");
    app.handleKeys("\r");
    await app.settle();
    expect(app.mode).toBe("normal");
    expect(app.activeTab.matches.length).toBeGreaterThan(0);
    expect(app.render().some((row) => row.text.includes("\x1b[1;7mcontent\x1b[0m"))).toBe(true);
    const first = app.activeTab.matchIndex;
    app.handleKeys("n");
    expect(app.activeTab.matchIndex).not.toBe(first);
    app.handleKeys("N");
    expect(app.activeTab.matchIndex).toBe(first);
  });

  it("shows bookmarks and opens the selected one", async () => {
    const { app } = makeApp({
      loadPageImpl: async (url) => ({
        url,
        article: article({ title: `T ${url}` }),
        usedHeadless: false,
      }),
    });
    await app.openUrl("https://ex.com/one");
    app.handleKeys("m");
    app.handleKeys("v");
    expect(app.mode).toBe("bookmarks");
    const screen = app.render();
    expect(screen.some((row) => row.text.includes("1. T https://ex.com/one"))).toBe(true);
    app.handleKeys("\x1b");
    expect(app.mode).toBe("normal");
  });

  it("opens tabs, switches them and closes the active one", async () => {
    const { app } = makeApp();
    await app.openUrl("https://ex.com/a");
    app.handleKeys("t");
    expect(app.tabs).toHaveLength(2);
    expect(app.mode).toBe("address");
    app.handleKeys("\x1b");
    await app.openUrl("https://ex.com/b");
    expect(app.tabs).toHaveLength(2);
    expect(app.activeTab.url).toBe("https://ex.com/b");
    app.handleKeys("[");
    expect(app.activeTab.url).toBe("https://ex.com/a");
    app.handleKeys("]");
    expect(app.activeTab.url).toBe("https://ex.com/b");
    app.handleKeys("w");
    expect(app.tabs).toHaveLength(1);
    expect(app.activeTab.url).toBe("https://ex.com/a");
  });

  it("exports the current page as markdown", async () => {
    const { app, writeExport } = makeApp();
    await app.openUrl("https://ex.com/a");
    app.handleKeys("E");
    await app.settle();
    expect(writeExport).toHaveBeenCalled();
    const markdown = writeExport.mock.calls[0]?.[0] ?? "";
    expect(markdown).toContain("# Test Page");
    expect(app.status).toContain("/tmp/Test Page.md");
  });

  it("quits on q and ctrl-c, and closes help on any key", async () => {
    const { app } = makeApp();
    app.handleKeys("?");
    expect(app.mode).toBe("help");
    const helpText = app
      .render()
      .map((row) => row.text.replaceAll("\x1b", "").replace(/\[[0-9;]*m/g, ""))
      .join("\n");
    expect(helpText).toContain("⌂");
    expect(helpText).toContain("⚙");
    expect(helpText).toContain("s            settings");
    app.handleKeys(" ");
    expect(app.mode).toBe("normal");
    app.handleKeys("q");
    expect(app.quit).toBe(true);
    const second = makeApp().app;
    second.handleKeys("\x03");
    expect(second.quit).toBe(true);
  });

  it("shows a notice when the page came from the reader mirror", async () => {
    const { app } = makeApp({
      loadPageImpl: async (url) => ({
        url,
        article: article(),
        usedHeadless: false,
        source: "mirror",
      }),
    });
    await app.openUrl("https://ex.com/blocked");
    expect(app.status).toContain("reader mirror");
  });

  it("invokes the headless warning notice", async () => {
    const { app } = makeApp({
      loadPageImpl: async (url) => ({
        url,
        article: article(),
        usedHeadless: false,
        warning: "Headless fallback failed: no chrome",
      }),
    });
    await app.openUrl("https://ex.com/a");
    expect(app.status).toContain("no chrome");
  });
});

describe("App images", () => {
  function imageApp(
    protocol: ImageProtocol,
    fetchImageImpl?: (url: string) => Promise<Uint8Array>,
  ) {
    return makeApp({
      protocol,
      width: 80,
      height: 20,
      loadPageImpl: async (url) => ({
        url,
        article: article({
          html: '<p>text</p><img src="https://ex.com/i.png" alt="pic">',
          images: [{ index: 1, alt: "pic", url: "https://ex.com/i.png" }],
        }),
        usedHeadless: false,
      }),
      ...(fetchImageImpl === undefined
        ? {}
        : { fetchImageImpl: async (url: string) => fetchImageImpl(url) }),
    });
  }

  it("preloads page images into escapes when a protocol is available", async () => {
    const fetchImage = vi.fn(async () => testPng());
    const app = imageApp("kitty", fetchImage).app;
    await app.openUrl("https://ex.com/a");
    const uploads = app.drainImageUploads();
    expect(uploads).toContain("\x1b_Ga=t");
    expect(uploads).toContain("f=100");
    expect(uploads).toContain("i=");
    const row = app.render().find((image) => image.image?.includes("\x1b_Ga=p"));
    expect(row?.image).toContain("\x1b_Ga=p");
    expect(row?.image).not.toContain("a=t");
    // Square image: fitted to 8 rows x 16 cols and left-aligned in the margin
    expect(row?.image).toMatch(/c=16,r=8/);
    expect(row?.col).toBe(3);
    await app.loadVisibleImages();
    expect(fetchImage).toHaveBeenCalledTimes(1);
  });

  it("keeps the placeholder when image loading fails", async () => {
    const app = imageApp("kitty", async () => {
      throw new Error("offline");
    }).app;
    await app.openUrl("https://ex.com/a");
    await app.loadVisibleImages();
    const row = app.render().find((row) => row.text.includes("[image: pic]"));
    expect(row?.image).toBeNull();
    expect(row?.text).toContain("[image: pic]");
  });

  it("lays text beside the image and only paints images that fit above the status bar", async () => {
    const app = makeApp({
      protocol: "kitty",
      width: 80,
      height: 14,
      loadPageImpl: async (url) => ({
        url,
        article: article({
          html: '<p><img src="https://ex.com/i.png" alt="pic"></p><p>after</p>',
          text: "after",
          images: [{ index: 1, alt: "pic", url: "https://ex.com/i.png" }],
          links: [],
        }),
        usedHeadless: false,
      }),
      fetchImageImpl: async () => testPng(),
    }).app;
    await app.openUrl("https://ex.com/a");
    const imageDoc = app.activeTab.doc.findIndex((line) => line.style === "image");
    expect(imageDoc).toBeGreaterThanOrEqual(0);
    const beside = app.activeTab.doc[imageDoc + 1];
    expect(beside?.text).toBe(`${" ".repeat(18)}after`);
    const atTop = app.render();
    expect(atTop[4 + imageDoc]?.image).toContain("\x1b_Ga=p");
    expect(atTop[4 + imageDoc]?.image).toContain("r=6");
    expect(atTop[4 + imageDoc]?.image).toContain("y=0");
    expect(atTop[4 + imageDoc]?.image).toContain("h=48");
    app.handleKeys("jj");
    const scrolled = app.render();
    expect(scrolled[4 + imageDoc - 2]?.image).toContain("\x1b_Ga=p");
    expect(scrolled[4 + imageDoc - 2]?.image).toContain("r=8");
    expect(scrolled[4 + imageDoc - 2]?.image).not.toContain("y=");
    expect(scrolled[4 + imageDoc - 1]?.text).toContain("after");
  });

  it("uploads a Kitty image once with an id and reuses placement commands", async () => {
    const app = imageApp("kitty", async () => testPng()).app;
    await app.openUrl("https://ex.com/a");
    await app.loadVisibleImages();
    const uploads = app.drainImageUploads();
    expect(uploads).toContain("\x1b_Ga=t");
    expect(uploads).not.toContain("a=p");
    const uploadId = /i=(\d+)/.exec(uploads)?.[1];
    expect(uploadId).toBeDefined();
    const first = app.render().find((row) => row.image?.includes("\x1b_Ga=p"));
    expect(first?.image).toContain(`i=${uploadId}`);
    expect(first?.image).toContain("c=16,r=8");
    const second = app.render().find((row) => row.image?.includes("\x1b_Ga=p"));
    expect(second?.image).toContain(`i=${uploadId}`);
    expect(second?.image).toContain("c=16,r=8");
    expect(second?.image).not.toContain("m=0;");
  });

  it("crops partially scrolled Kitty images and keeps them clickable", async () => {
    const app = makeApp({
      protocol: "kitty",
      width: 80,
      height: 20,
      loadPageImpl: async (url) => ({
        url,
        article: article({
          html: `<p>${"before words ".repeat(120)}</p><img src="https://ex.com/i.png" alt="pic"><p>${"after words ".repeat(160)}</p>`,
          text: "before after",
          images: [{ index: 1, alt: "pic", url: "https://ex.com/i.png" }],
          links: [],
        }),
        usedHeadless: false,
      }),
      fetchImageImpl: async () => testPng(64, 64),
    }).app;
    await app.openUrl("https://ex.com/a");
    const anchor = app.activeTab.doc.findIndex((line) => line.style === "image");
    expect(anchor).toBeGreaterThanOrEqual(0);
    while (app.activeTab.scroll < anchor) {
      app.handleKeys("j");
    }
    await app.loadVisibleImages();
    app.render();
    while (app.activeTab.scroll < anchor + 2) {
      app.handleKeys("j");
    }
    const rows = app.render();
    const top = rows[4];
    expect(top?.image).toContain("\x1b_Ga=p");
    expect(top?.image).toContain("c=16");
    expect(top?.image).toContain("r=6");
    expect(top?.image).toContain("y=16");
    expect(top?.image).toContain("h=48");
    expect(top?.overlay).toBe(true);
    app.handleKeys("\x1b[<0;3;5M");
    app.handleKeys("\x1b[<0;3;5m");
    expect(app.mode).toBe("image");
    const modal = app.render();
    expect(modal.some((row) => row.image?.includes("\x1b_Ga=p"))).toBe(true);
  });

  it("renders consecutive linked images at full fit rows without collapsing", async () => {
    const urls = [0, 1, 2, 3].map((index) => `https://ex.com/p${index}.jpeg`);
    const app = makeApp({
      protocol: "kitty",
      width: 80,
      height: 50,
      loadPageImpl: async (url) => ({
        url,
        article: article({
          html:
            "<p>intro</p>" +
            urls
              .map(
                (imageUrl, index) =>
                  `<p><a href="https://ex.com/post/${index}"><img src="${imageUrl}" alt="Photo ${index}"></a></p>`,
              )
              .join(""),
          text: "intro",
          links: urls.map((_, index) => ({
            index: index + 1,
            text: `Post ${index}`,
            url: `https://ex.com/post/${index}`,
          })),
          images: urls.map((imageUrl, index) => ({
            index: index + 1,
            alt: `Photo ${index}`,
            url: imageUrl,
          })),
        }),
        usedHeadless: false,
      }),
      fetchImageImpl: async () => testPng(345, 194),
    }).app;
    await app.openUrl("https://ex.com/a");
    await app.loadVisibleImages();
    const rendered = app.render();
    const imageRows = rendered.filter((row) => row.image !== null);
    expect(imageRows).toHaveLength(4);
    for (const row of imageRows) {
      expect(row.image).toContain("c=25,r=7");
      expect(row.image).not.toContain("r=1");
    }
    const anchors = app.activeTab.doc
      .map((line, index) => (line.sideImage === undefined ? -1 : index))
      .filter((index) => index >= 0);
    expect(anchors).toHaveLength(4);
    for (let index = 1; index < anchors.length; index += 1) {
      expect((anchors[index] ?? 0) - (anchors[index - 1] ?? 0)).toBeGreaterThanOrEqual(7);
    }
    app.handleKeys("j".repeat(8));
    const scrolled = app.render();
    expect(scrolled.some((row) => row.image?.includes("r=1;"))).toBe(false);
  });

  it("preuploads every displayed Kitty image before first paint and scrolls without payloads", async () => {
    const png = testPng(64, 64);
    const payload = Buffer.from(png).toString("base64");
    const fetchImage = vi.fn(async (_url: string) => png);
    const app = makeApp({
      protocol: "kitty",
      width: 80,
      height: 20,
      loadPageImpl: async (url) => ({
        url,
        article: article({
          html: `<p>start</p><img src="https://ex.com/top.png" alt="top"><p>${"paragraph words ".repeat(80)}</p><img src="https://ex.com/low.png" alt="low"><p>end</p>`,
          images: [
            { index: 1, alt: "top", url: "https://ex.com/top.png" },
            { index: 2, alt: "low", url: "https://ex.com/low.png" },
          ],
        }),
        usedHeadless: false,
      }),
      fetchImageImpl: fetchImage,
    }).app;
    await app.openUrl("https://ex.com/a");
    expect(fetchImage).toHaveBeenCalledTimes(2);

    const writes: string[] = [];
    const dataHandlers: Array<(chunk: Buffer | string) => void> = [];
    const stdout = {
      isTTY: true,
      columns: 80,
      rows: 20,
      write(text: string) {
        writes.push(text);
        return true;
      },
      on() {
        return this;
      },
      off() {
        return this;
      },
    };
    const stdin = {
      isTTY: true,
      setRawMode() {},
      resume() {},
      pause() {},
      on(event: "data", listener: (chunk: Buffer | string) => void) {
        if (event === "data") {
          dataHandlers.push(listener);
        }
        return this;
      },
      off() {
        return this;
      },
    };
    const send = (text: string) => {
      for (const handler of dataHandlers) {
        handler(text);
      }
    };
    const running = runTerminal(app, { stdin, stdout });
    const firstFrame = writes.find((chunk) => chunk.includes("\x1b[?2026h"));
    expect(firstFrame).toBeDefined();
    // Both images, including the below-the-fold one, are transmitted before placements.
    expect((firstFrame ?? "").split("\x1b_Ga=t").length - 1).toBe(2);
    expect(firstFrame).not.toContain("\x1b_Ga=T");
    expect(firstFrame?.indexOf("\x1b_Ga=t")).toBeLessThan(firstFrame?.indexOf("\x1b_Ga=p") ?? 0);
    expect(firstFrame).toContain(payload.slice(0, 80));

    writes.length = 0;
    send("j");
    await app.settle();
    await Promise.resolve();
    const scrollFrames = writes.filter((chunk) => chunk.includes("\x1b[?2026h"));
    expect(scrollFrames.length).toBeGreaterThan(0);
    for (const frame of scrollFrames) {
      expect(frame).not.toContain("\x1b_Ga=t");
      expect(frame).not.toContain("\x1b_Ga=T");
      expect(frame).not.toContain(payload.slice(0, 80));
      expect(frame).not.toContain("a=d,d=a");
    }
    expect(scrollFrames.some((frame) => frame.includes("\x1b_Ga=p"))).toBe(true);
    expect(scrollFrames.some((frame) => frame.includes("a=d,d=c"))).toBe(true);
    expect(fetchImage).toHaveBeenCalledTimes(2);

    send("q");
    await running;
  });

  it("ignores stale prefetched images after navigation but uploads them for the active page", async () => {
    const slow = Promise.withResolvers<Uint8Array>();
    const fetchImage = vi.fn((url: string) => {
      if (url.endsWith("slow.png")) {
        return slow.promise;
      }
      return Promise.resolve(testPng(64, 64));
    });
    const app = makeApp({
      protocol: "kitty",
      fetchImageImpl: fetchImage,
      loadPageImpl: async (url) => ({
        url,
        article: article({
          html: `<p>${url}</p><img src="https://ex.com/slow.png" alt="slow">`,
          images: [{ index: 1, alt: "slow", url: "https://ex.com/slow.png" }],
        }),
        usedHeadless: false,
      }),
    }).app;
    const first = app.openUrl("https://ex.com/one");
    await Promise.resolve();
    const second = app.openUrl("https://ex.com/two");
    slow.resolve(testPng(64, 64));
    await Promise.all([first, second]);
    expect(app.activeTab.url).toBe("https://ex.com/two");
    // The stale completion is ignored; the active page uploads the image exactly once.
    const uploads = app.drainImageUploads();
    expect(uploads.split("\x1b_Ga=t").length - 1).toBe(1);
    expect(uploads).toContain("i=");
    expect(app.render().some((row) => row.image?.includes("\x1b_Ga=p"))).toBe(true);
  });

  it("skips image fetching when the protocol is none", async () => {
    const fetchImage = vi.fn(async () => new Uint8Array([1]));
    const app = imageApp("none", fetchImage as unknown as (url: string) => Promise<Uint8Array>).app;
    await app.openUrl("https://ex.com/a");
    await app.loadVisibleImages();
    expect(fetchImage).not.toHaveBeenCalled();
  });
});

describe("App mouse", () => {
  function linkApp(extra?: { height?: number }) {
    return makeApp({
      ...(extra?.height === undefined ? {} : { height: extra.height }),
      loadPageImpl: async (url) => ({
        url,
        article: article({
          html: '<p><a href="https://ex.com/next">next</a> page</p>',
          text: "next page",
          links: [{ index: 1, text: "next", url: "https://ex.com/next" }],
        }),
        usedHeadless: false,
      }),
    }).app;
  }

  it("clicks the URL bar to edit the current URL", async () => {
    const app = linkApp();
    await app.openUrl("https://ex.com/a");
    app.render();
    app.handleKeys("\x1b[<0;14;1M\x1b[<0;14;1m");
    expect(app.mode).toBe("address");
    expect(app.input).toBe("https://ex.com/a");
    app.handleKeys("\x7f" + "b"); // drop trailing "a", type "b" -> https://ex.com/b
    app.handleKeys("\r");
    await app.settle();
    expect(app.activeTab.url).toBe("https://ex.com/b");
    expect(app.mode).toBe("normal");
  });

  it("uses Chrome-like tab shortcuts: Ctrl-T, Ctrl-W and bracket tab switching", async () => {
    const app = linkApp();
    await app.openUrl("https://ex.com/a");
    app.handleKeys("\x18"); // Ctrl-T
    expect(app.tabs).toHaveLength(2);
    expect(app.mode).toBe("address");
    expect(app.render()[0]?.text).toContain("[2/2]");
    app.handleKeys("\x1b");
    await app.openUrl("https://ex.com/b");
    app.handleKeys("["); // prev tab
    expect(app.activeTab.url).toBe("https://ex.com/a");
    app.handleKeys("]"); // next tab
    expect(app.activeTab.url).toBe("https://ex.com/b");
    app.handleKeys("\x17"); // Ctrl-W closes active tab
    expect(app.tabs).toHaveLength(1);
    expect(app.activeTab.url).toBe("https://ex.com/a");
  });

  it("clicks a link to navigate inside scrynet", async () => {
    const app = linkApp();
    await app.openUrl("https://ex.com/a");
    const rows = app.render();
    const rowIndex = rows.findIndex((row) => row.text.includes("\x1b]8;;https://ex.com/next"));
    expect(rowIndex).toBeGreaterThanOrEqual(2);
    app.handleKeys(`\x1b[<0;3;${rowIndex + 1}M`);
    app.handleKeys(`\x1b[<0;3;${rowIndex + 1}m`);
    await app.settle();
    expect(app.activeTab.url).toBe("https://ex.com/next");
  });

  it("ignores clicks outside link spans and in non-normal modes", async () => {
    const app = linkApp();
    await app.openUrl("https://ex.com/a");
    app.render();
    app.handleKeys("\x1b[<0;1;3M");
    await app.settle();
    expect(app.activeTab.url).toBe("https://ex.com/a");
    app.handleKeys("v");
    app.handleKeys("\x1b[<0;1;3M");
    await app.settle();
    expect(app.activeTab.url).toBe("https://ex.com/a");
  });

  it("scrolls one line per wheel event for a natural trackpad feel", async () => {
    const { app } = makeApp({ height: 10 });
    await app.openUrl("https://ex.com/a");
    app.handleKeys("\x1b[<65;11;11M");
    expect(app.activeTab.scroll).toBe(1);
    app.handleKeys("\x1b[<65;11;11M\x1b[<65;11;11M");
    expect(app.activeTab.scroll).toBe(3);
    app.handleKeys("\x1b[<64;11;11M");
    expect(app.activeTab.scroll).toBe(2);
    app.handleKeys("\x1b[<68;11;11M"); // shift + wheel up still scrolls up
    expect(app.activeTab.scroll).toBe(1);
  });

  it("ignores horizontal wheel gestures", async () => {
    const { app } = makeApp({ height: 10 });
    await app.openUrl("https://ex.com/a");
    app.handleKeys("\x1b[<66;11;11M\x1b[<67;11;11M");
    expect(app.activeTab.scroll).toBe(0);
  });
});

describe("App text selection", () => {
  function selectableApp() {
    const clipboard = vi.fn();
    const { app } = makeApp({
      clipboard,
      loadPageImpl: async (url) => ({
        url,
        article: {
          title: "Test Page",
          html: "<p>hello world</p><p>second line</p>",
          text: "hello world second line",
          links: [],
          images: [],
        },
        usedHeadless: false,
      }),
    });
    return { app, clipboard };
  }

  it("drag-selects rendered text and copies it on release", async () => {
    const { app, clipboard } = selectableApp();
    await app.openUrl("https://ex.com/a");
    app.render();
    // rows: 2 = "Test Page", 3 = "", 4 = "hello world", 5 = "", 6 = "second line"
    app.handleKeys("\x1b[<0;3;5M"); // press on title row 4 col 0
    app.handleKeys("\x1b[<32;7;7M"); // drag to "hello" row 6 col 4
    const during = app.render();
    expect(during.some((row) => row.text.includes("\x1b[7mhello\x1b[27m"))).toBe(true);
    app.handleKeys("\x1b[<0;7;7m"); // release
    expect(clipboard).toHaveBeenCalledWith("Test Page\n\nhello");
    expect(app.status).toContain("Copied");
  });

  it("keeps the selection highlighted while scrolling and clears it with Esc", async () => {
    const { app } = selectableApp();
    await app.openUrl("https://ex.com/a");
    app.render();
    app.handleKeys("\x1b[<0;3;7M");
    app.handleKeys("\x1b[<32;7;7M");
    app.handleKeys("\x1b[<0;7;7m");
    app.handleKeys("j");
    const scrolled = app.render();
    expect(scrolled.some((row) => row.text.includes("\x1b[7mhello\x1b[27m"))).toBe(true);
    app.handleKeys("\x1b");
    const cleared = app.render();
    expect(cleared.some((row) => row.text.includes("\x1b[7mhello\x1b[27m"))).toBe(false);
  });

  it("selects multiple lines across the full width", async () => {
    const { app, clipboard } = selectableApp();
    await app.openUrl("https://ex.com/a");
    app.render();
    app.handleKeys("\x1b[<0;5;7M"); // press row 6 col 2 ("llo world")
    app.handleKeys("\x1b[<32;8;9M"); // drag to row 8 col 5 ("second")
    app.handleKeys("\x1b[<0;8;9m");
    expect(clipboard).toHaveBeenCalledWith("llo world\n\nsecond");
  });

  it("selects address bar text by dragging without entering edit mode", async () => {
    const { app, clipboard } = selectableApp();
    await app.openUrl("https://ex.com/a");
    app.render();
    app.handleKeys("\x1b[<0;13;1M"); // press at URL start
    app.handleKeys("\x1b[<32;30;1M"); // drag right along the bar
    app.handleKeys("\x1b[<0;30;1m");
    expect(app.mode).toBe("normal");
    expect(clipboard).toHaveBeenCalled();
    const copied = clipboard.mock.calls[0]?.[0] ?? "";
    expect(copied).toContain("https://");
  });
});

describe("App image prefetch", () => {
  it("prefetches all displayed image URLs up front with bounded concurrency and stable scroll", async () => {
    const urls = Array.from({ length: 8 }, (_, index) => `https://ex.com/img${index}.png`);
    const unused = "https://ex.com/unused.png";
    const requests: string[] = [];
    const resolvers = new Map<string, (bytes: Uint8Array) => void>();
    let active = 0;
    let maxActive = 0;
    const fetchImageImpl = (url: string) =>
      new Promise<Uint8Array>((resolve) => {
        requests.push(url);
        active += 1;
        maxActive = Math.max(maxActive, active);
        resolvers.set(url, (bytes) => {
          active -= 1;
          resolve(bytes);
        });
      });
    const app = makeApp({
      protocol: "kitty",
      width: 80,
      height: 20,
      fetchImageImpl: fetchImageImpl as unknown as (url: string) => Promise<Uint8Array>,
      loadPageImpl: async (url) => ({
        url,
        article: article({
          html:
            `<p>${"intro text ".repeat(30)}</p>` +
            urls
              .map(
                (imageUrl, index) =>
                  `<p>paragraph ${index}</p><img src="${imageUrl}" alt="img ${index}">`,
              )
              .join(""),
          text: "intro text",
          images: [
            ...urls.map((imageUrl, index) => ({
              index: index + 1,
              alt: `img ${index}`,
              url: imageUrl,
            })),
            { index: 99, alt: "unused", url: unused },
          ],
        }),
        usedHeadless: false,
      }),
    }).app;
    const opening = app.openUrl("https://ex.com/gallery");
    const flush = async (count = 12) => {
      for (let index = 0; index < count; index += 1) {
        await Promise.resolve();
      }
    };
    await flush();
    expect(app.activeTab.loading).toBe(true);
    expect(requests).toHaveLength(5);
    expect(maxActive).toBe(5);
    expect(requests).not.toContain(unused);
    const resolved = new Set<string>();
    while (requests.length < urls.length) {
      const next = [...resolvers.entries()].find(([url]) => !resolved.has(url));
      if (next === undefined) {
        break;
      }
      resolved.add(next[0]);
      next[1](testPng());
      await flush();
    }
    for (const [url, resolve] of resolvers) {
      if (!resolved.has(url)) {
        resolved.add(url);
        resolve(testPng());
      }
    }
    await opening;
    await flush();
    expect(requests.filter((url) => url === unused)).toEqual([]);
    expect([...requests].sort()).toEqual([...urls].sort());
    expect(maxActive).toBeLessThanOrEqual(5);
    expect(app.activeTab.loading).toBe(false);
    const docSnapshot = app.activeTab.doc.map((line) => `${line.style}:${line.text}`);
    const fetchCount = requests.length;
    app.handleKeys("j".repeat(12));
    app.render();
    app.render();
    expect(requests).toHaveLength(fetchCount);
    expect(app.activeTab.doc.map((line) => `${line.style}:${line.text}`)).toEqual(docSnapshot);
  });

  it("keeps failure placeholders stable without retrying on scroll", async () => {
    const requests: string[] = [];
    const fetchImage = vi.fn(async (url: string) => {
      requests.push(url);
      if (url.includes("bad")) {
        throw new Error("offline");
      }
      return testPng();
    });
    const app = makeApp({
      protocol: "kitty",
      width: 80,
      height: 20,
      fetchImageImpl: fetchImage as unknown as (url: string) => Promise<Uint8Array>,
      loadPageImpl: async (url) => ({
        url,
        article: article({
          html: `<p>${"text ".repeat(40)}</p><img src="https://ex.com/bad.png" alt="Bad"><img src="https://ex.com/good.png" alt="Good">`,
          text: "text",
          images: [
            { index: 1, alt: "Bad", url: "https://ex.com/bad.png" },
            { index: 2, alt: "Good", url: "https://ex.com/good.png" },
          ],
        }),
        usedHeadless: false,
      }),
    }).app;
    await app.openUrl("https://ex.com/a");
    expect(requests).toHaveLength(2);
    const before = app.render();
    expect(before.some((row) => row.text.includes("[image: Bad]") && row.image === null)).toBe(
      true,
    );
    expect(before.some((row) => row.image !== null)).toBe(true);
    app.handleKeys("j".repeat(3));
    app.render();
    expect(fetchImage).toHaveBeenCalledTimes(2);
  });

  it("ignores stale prefetch after navigation and after closing the tab", async () => {
    const resolvers = new Map<string, (bytes: Uint8Array) => void>();
    const requests: string[] = [];
    const fetchImageImpl = (url: string) =>
      new Promise<Uint8Array>((resolve) => {
        requests.push(url);
        resolvers.set(url, resolve);
      });
    const app = makeApp({
      protocol: "kitty",
      width: 80,
      height: 20,
      fetchImageImpl: fetchImageImpl as unknown as (url: string) => Promise<Uint8Array>,
      loadPageImpl: async (url) => {
        const page = url.includes("/b") ? "B" : url.includes("/c") ? "C" : "A";
        return {
          url,
          article: article({
            title: `Page ${page}`,
            html: `<p>${"words ".repeat(40)}</p><img src="https://ex.com/${page}.png" alt="${page}">`,
            text: "words",
            images: [{ index: 1, alt: page, url: `https://ex.com/${page}.png` }],
          }),
          usedHeadless: false,
        };
      },
    }).app;
    const flush = async (count = 8) => {
      for (let index = 0; index < count; index += 1) {
        await Promise.resolve();
      }
    };
    const first = app.openUrl("https://ex.com/a");
    await flush();
    expect(requests).toContain("https://ex.com/A.png");
    const second = app.openUrl("https://ex.com/b");
    await flush();
    expect(requests).toContain("https://ex.com/B.png");
    resolvers.get("https://ex.com/B.png")?.(testPng());
    await second;
    expect(app.activeTab.url).toBe("https://ex.com/b");
    expect(app.activeTab.title).toBe("Page B");
    resolvers.get("https://ex.com/A.png")?.(testPng());
    await first;
    expect(app.activeTab.url).toBe("https://ex.com/b");
    expect(app.activeTab.title).toBe("Page B");
    expect(app.activeTab.loading).toBe(false);
    // Close a tab while its image prefetch is still pending.
    const third = app.openUrl("https://ex.com/c");
    await flush();
    expect(requests).toContain("https://ex.com/C.png");
    app.handleKeys("w");
    resolvers.get("https://ex.com/C.png")?.(testPng());
    await third;
    expect(app.tabs).toHaveLength(1);
    expect(app.activeTab.url).toBe("");
  });

  it("deduplicates concurrent fetches of the same image across tabs", async () => {
    let resolveImage: ((bytes: Uint8Array) => void) | undefined;
    const fetchImage = vi.fn(
      () =>
        new Promise<Uint8Array>((resolve) => {
          resolveImage = resolve;
        }),
    );
    const shared = "https://ex.com/shared.png";
    const app = makeApp({
      protocol: "kitty",
      width: 80,
      height: 20,
      fetchImageImpl: fetchImage as unknown as (url: string) => Promise<Uint8Array>,
      loadPageImpl: async (url) => ({
        url,
        article: article({
          html: `<p>${"words ".repeat(30)}</p><img src="${shared}" alt="Shared">`,
          text: "words",
          images: [{ index: 1, alt: "Shared", url: shared }],
        }),
        usedHeadless: false,
      }),
    }).app;
    const flush = async (count = 10) => {
      for (let index = 0; index < count; index += 1) {
        await Promise.resolve();
      }
    };
    const first = app.openUrl("https://ex.com/one");
    await flush();
    app.handleKeys("t");
    app.handleKeys("\x1b");
    const second = app.openUrl("https://ex.com/two");
    await flush();
    expect(fetchImage).toHaveBeenCalledTimes(1);
    resolveImage?.(testPng());
    await Promise.all([first, second]);
    expect(app.tabs).toHaveLength(2);
    expect(app.tabs.every((tab) => tab.doc.some((line) => line.image !== null))).toBe(true);
  });
});

describe("App image zoom modal", () => {
  function modalApp(protocol: ImageProtocol = "kitty") {
    const { app } = makeApp({
      protocol,
      width: 80,
      height: 20,
      loadPageImpl: async (url) => ({
        url,
        article: article({
          html: '<p>before</p><p><img src="https://ex.com/i.png" alt="pic"></p><p>after</p>',
          text: "before after",
          images: [{ index: 1, alt: "pic", url: "https://ex.com/i.png" }],
          links: [],
        }),
        usedHeadless: false,
      }),
      fetchImageImpl: async () => testPng(),
    });
    return app;
  }

  it("opens a clicked image centered in a larger modal layout", async () => {
    const app = modalApp();
    await app.openUrl("https://ex.com/a");
    const imageRow = app.render().findIndex((row) => row.image !== null);
    expect(imageRow).toBeGreaterThanOrEqual(2);
    app.handleKeys(`\x1b[<0;3;${imageRow + 1}M\x1b[<0;3;${imageRow + 1}m`);
    expect(app.mode).toBe("image");
    const rows = app.render();
    expect(rows).toHaveLength(20);
    expect(rows[0]?.text).toContain("pic");
    expect(rows[0]?.text).toContain("Esc");
    const imgIndex = rows.findIndex((row) => row.image !== null);
    expect(imgIndex).toBe(1);
    expect(rows[imgIndex]?.image).toContain("c=36,r=18");
    expect(rows[imgIndex]?.col).toBe(23);
  });

  it("closes on a click outside the image and stays open inside it", async () => {
    const app = modalApp();
    await app.openUrl("https://ex.com/a");
    const imageRow = app.render().findIndex((row) => row.image !== null);
    app.handleKeys(`\x1b[<0;3;${imageRow + 1}M\x1b[<0;3;${imageRow + 1}m`);
    app.handleKeys("\x1b[<0;31;6M\x1b[<0;31;6m"); // inside: rows 1..18, cols 22..57
    expect(app.mode).toBe("image");
    app.handleKeys("\x1b[<0;1;1M\x1b[<0;1;1m"); // title row, outside
    expect(app.mode).toBe("normal");
  });

  it("closes the modal with Escape", async () => {
    const app = modalApp();
    await app.openUrl("https://ex.com/a");
    const imageRow = app.render().findIndex((row) => row.image !== null);
    app.handleKeys(`\x1b[<0;3;${imageRow + 1}M\x1b[<0;3;${imageRow + 1}m`);
    expect(app.mode).toBe("image");
    app.handleKeys("\x1b");
    expect(app.mode).toBe("normal");
  });

  it("opens an info modal when the terminal has no inline image support", async () => {
    const app = modalApp("none");
    await app.openUrl("https://ex.com/a");
    const imageRow = app.render().findIndex((row) => row.text.includes("[image: pic]"));
    app.handleKeys(`\x1b[<0;1;${imageRow + 1}M\x1b[<0;1;${imageRow + 1}m`);
    expect(app.mode).toBe("image");
    const rows = app.render();
    expect(rows.some((row) => row.text.includes("not supported"))).toBe(true);
    expect(rows.some((row) => row.text.includes("https://ex.com/i.png"))).toBe(true);
    app.handleKeys("\x1b");
    expect(app.mode).toBe("normal");
  });
});

describe("App usability shortcuts", () => {
  it("Ctrl-L opens the address bar with the current URL", async () => {
    const { app } = makeApp();
    await app.openUrl("https://ex.com/a");
    app.handleKeys("\x0c");
    expect(app.mode).toBe("address");
    expect(app.input).toBe("https://ex.com/a");
  });

  it("Ctrl-R reloads the current page", async () => {
    let calls = 0;
    const { app } = makeApp({
      loadPageImpl: async (url) => {
        calls += 1;
        return { url, article: article(), usedHeadless: false };
      },
    });
    await app.openUrl("https://ex.com/a");
    app.handleKeys("\x12");
    await app.settle();
    expect(calls).toBe(2);
  });

  it("space scrolls one page down", async () => {
    const { app } = makeApp({ height: 10 });
    await app.openUrl("https://ex.com/a");
    app.handleKeys(" ");
    expect(app.activeTab.scroll).toBe(4);
  });

  it("Ctrl-C copies the selection when present and quits otherwise", async () => {
    const clipboard = vi.fn();
    const { app } = makeApp({
      clipboard,
      loadPageImpl: async (url) => ({
        url,
        article: article({ html: "<p>hello world</p>", text: "hello world" }),
        usedHeadless: false,
      }),
    });
    await app.openUrl("https://ex.com/a");
    app.render();
    app.handleKeys("\x1b[<0;3;7M"); // press row 6 col 0 ("hello world")
    app.handleKeys("\x1b[<32;7;7M"); // drag through col 4 ("hello")
    app.handleKeys("\x1b[<0;7;7m");
    clipboard.mockClear();
    app.handleKeys("\x03");
    expect(clipboard).toHaveBeenCalledWith("hello");
    expect(app.quit).toBe(false);
    app.handleKeys("\x1b"); // clear selection
    app.handleKeys("\x03");
    expect(app.quit).toBe(true);
  });

  it("shows scroll percentage and search match counter in the status bar", async () => {
    const { app } = makeApp({ height: 10 });
    await app.openUrl("https://ex.com/a");
    app.handleKeys("G");
    expect(app.render().at(-1)?.text).toContain("100%");
    app.handleKeys("g");
    app.handleKeys("/content\r");
    const status = app.render().at(-1)?.text ?? "";
    expect(status).toContain("match 1/");
  });
});

describe("App top bar navigation buttons", () => {
  it("clicks back, forward and reload glyphs on the top bar", async () => {
    const loads: string[] = [];
    const { app } = makeApp({
      loadPageImpl: async (url) => {
        loads.push(url);
        return { url, article: article({ title: `T ${url}` }), usedHeadless: false };
      },
    });
    await app.openUrl("https://ex.com/a");
    await app.openUrl("https://ex.com/b");
    expect(app.render()[0]?.text).toContain("←");
    app.handleKeys("\x1b[<0;2;1M\x1b[<0;2;1m"); // back button zone
    await app.settle();
    expect(app.activeTab.url).toBe("https://ex.com/a");
    app.handleKeys("\x1b[<0;5;1M\x1b[<0;5;1m"); // forward button zone
    await app.settle();
    expect(app.activeTab.url).toBe("https://ex.com/b");
    const before = loads.length;
    app.handleKeys("\x1b[<0;9;1M\x1b[<0;9;1m"); // reload button zone
    await app.settle();
    expect(loads.length).toBe(before + 1);
    expect(app.activeTab.url).toBe("https://ex.com/b");
  });

  it("dims disabled navigation buttons and ignores their clicks", async () => {
    const { app } = makeApp({
      loadPageImpl: async (url) => ({
        url,
        article: article({ title: `T ${url}` }),
        usedHeadless: false,
      }),
    });
    await app.openUrl("https://ex.com/a");
    expect(app.render()[0]?.text).toContain("\x1b[2m ←  \x1b[22m");
    expect(app.render()[0]?.text).toContain("\x1b[2m →  \x1b[22m");
    app.handleKeys("\x1b[<0;2;1M\x1b[<0;2;1m");
    app.handleKeys("\x1b[<0;5;1M\x1b[<0;5;1m");
    await app.settle();
    expect(app.activeTab.url).toBe("https://ex.com/a");
  });
});

describe("App top bar hit areas and URL double-click", () => {
  it("accepts clicks across the full width of each button zone", async () => {
    const { app } = makeApp({
      loadPageImpl: async (url) => ({
        url,
        article: article({ title: `T ${url}` }),
        usedHeadless: false,
      }),
    });
    await app.openUrl("https://ex.com/a");
    await app.openUrl("https://ex.com/b");
    // column 0 (start of back zone) and column 3 (end of back zone) both go back
    app.handleKeys("\x1b[<0;1;1M\x1b[<0;1;1m");
    await app.settle();
    expect(app.activeTab.url).toBe("https://ex.com/a");
    app.handleKeys("\x1b[<0;5;1M\x1b[<0;5;1m"); // col 4 start of forward zone
    await app.settle();
    expect(app.activeTab.url).toBe("https://ex.com/b");
    app.handleKeys("\x1b[<0;12;1M\x1b[<0;12;1m"); // col 11 end of reload zone
    await app.settle();
    expect(app.activeTab.url).toBe("https://ex.com/b");
  });

  it("double-clicking the URL bar selects all input and Backspace deletes it", async () => {
    const { app } = makeApp();
    await app.openUrl("https://ex.com/a");
    app.render();
    app.handleKeys("\x1b[<0;14;1M\x1b[<0;14;1m"); // first click on URL text
    expect(app.mode).toBe("address");
    expect(app.input).toBe("https://ex.com/a");
    app.handleKeys("\x1b[<0;14;1M\x1b[<0;14;1m"); // second click within 500ms -> select all
    expect(app.render()[0]?.text).toContain("\x1b[7mhttps://ex.com/a\x1b[27m");
    app.handleKeys("\x7f");
    expect(app.input).toBe("");
    app.handleKeys("example.com");
    app.handleKeys("\r");
    await app.settle();
    expect(app.activeTab.url).toBe("https://example.com/");
  });

  it("typing replaces a select-all selection and Delete clears it too", async () => {
    const { app } = makeApp();
    await app.openUrl("https://ex.com/a");
    app.render();
    app.handleKeys("\x1b[<0;14;1M\x1b[<0;14;1m\x1b[<0;14;1M\x1b[<0;14;1m");
    app.handleKeys("x");
    expect(app.input).toBe("x");
    app.handleKeys("\x1b"); // cancel
    app.render();
    app.handleKeys("\x1b[<0;14;1M\x1b[<0;14;1m\x1b[<0;14;1M\x1b[<0;14;1m");
    app.handleKeys("\x1b[3~");
    expect(app.input).toBe("");
  });
});

describe("App clipboard shortcuts and universal selection", () => {
  it("copies a screen selection with Cmd-C and Ctrl-V/Cmd-V request the clipboard", async () => {
    const clipboard = vi.fn();
    const reader = vi.fn();
    const { app } = makeApp({ clipboard, clipboardReader: reader });
    await app.openUrl("https://ex.com/a");
    app.render();
    app.handleKeys("\x1b[<0;13;1M\x1b[<32;30;1M\x1b[<0;30;1m");
    expect(clipboard).toHaveBeenCalledTimes(1);
    clipboard.mockClear();
    app.handleKeys("\x1b[99;9u"); // Cmd-C
    expect(clipboard).toHaveBeenCalledTimes(1);
    app.handleKeys("\x1b[118;5u"); // Ctrl-V
    expect(reader).toHaveBeenCalledTimes(1);
    app.handleKeys("\x1b[118;9u"); // Cmd-V
    expect(reader).toHaveBeenCalledTimes(2);
  });

  it("pastes clipboard text into the URL bar and replaces a select-all", async () => {
    const { app } = makeApp();
    await app.openUrl("https://ex.com/a");
    app.render();
    app.handleKeys("\x0c"); // Ctrl-L edit
    app.handleKeys("\x1b]52;c;aHR0cHM6Ly9uZXcuZXgveA==\x07"); // https://new.ex/x
    expect(app.input).toBe("https://ex.com/a");
    app.handleKeys("\x1b");
    app.render();
    app.handleKeys("\x1b[<0;14;1M\x1b[<0;14;1m\x1b[<0;14;1M\x1b[<0;14;1m");
    expect(app.render()[0]?.text).toContain("\x1b[7mhttps://ex.com/a\x1b[27m");
    app.handleKeys("\x1b[118;5u"); // Ctrl-V requests clipboard
    app.handleKeys("\x1b]52;c;aHR0cHM6Ly9uZXcuZXgveA==\x07");
    expect(app.input).toBe("https://new.ex/x");
    app.handleKeys("\r");
    await app.settle();
    expect(app.activeTab.url).toBe("https://new.ex/x");
  });

  it("handles bracketed paste including split chunks and replaces selected URL", async () => {
    const { app } = makeApp();
    await app.openUrl("https://ex.com/a");
    app.handleKeys("\x0c");
    app.handleKeys("\x1b[200~hello ");
    app.handleKeys("world\x1b[201~");
    expect(app.input).toBe("https://ex.com/ahello world");
  });

  it("selects and copies text rendered in help and bookmarks overlays", async () => {
    const clipboard = vi.fn();
    const { app } = makeApp({ clipboard });
    await app.openUrl("https://ex.com/a");
    app.render();
    app.handleKeys("?");
    app.render();
    app.handleKeys("\x1b[<0;3;5M"); // press row 4 col 0
    app.handleKeys("\x1b[<32;12;5M");
    app.handleKeys("\x1b[<0;12;5m");
    expect(clipboard).toHaveBeenCalled();
    expect(clipboard.mock.calls[0]?.[0]).toContain("scrynet");
  });

  it("selects and copies text in the image modal", async () => {
    const clipboard = vi.fn();
    const { app } = makeApp({
      clipboard,
      width: 80,
      height: 20,
      protocol: "kitty",
      loadPageImpl: async (url) => ({
        url,
        article: article({
          html: '<p><img src="https://ex.com/i.png" alt="pic"></p>',
          text: "x",
          images: [{ index: 1, alt: "pic", url: "https://ex.com/i.png" }],
        }),
        usedHeadless: false,
      }),
    });
    await app.openUrl("https://ex.com/a");
    const imageRow = app.render().findIndex((row) => row.text.includes("[image: pic]"));
    app.handleKeys(`\x1b[<0;1;${imageRow + 1}M\x1b[<0;1;${imageRow + 1}m`);
    expect(app.mode).toBe("image");
    const rows = app.render();
    const title = rows[0]?.text ?? "";
    expect(title).toContain("Esc");
    app.handleKeys("\x1b[<0;3;1M\x1b[<32;10;1M\x1b[<0;10;1m");
    expect(clipboard).toHaveBeenCalled();
    expect(app.mode).toBe("image"); // drag keeps the modal open
  });
});

describe("App broken image handling", () => {
  it("collapses unsupported or tiny images to one placeholder line without gaps", async () => {
    const { app } = makeApp({
      protocol: "kitty",
      width: 80,
      height: 20,
      loadPageImpl: async (url) => ({
        url,
        article: article({
          html: '<p><img src="https://ex.com/icon.webp" alt="Icona"></p><p>Dopo</p>',
          text: "Dopo",
          images: [{ index: 1, alt: "Icona", url: "https://ex.com/icon.webp" }],
          links: [],
        }),
        usedHeadless: false,
      }),
      fetchImageImpl: async () => new TextEncoder().encode("<svg></svg>"),
    });
    await app.openUrl("https://ex.com/a");
    await app.loadVisibleImages();
    const doc = app.activeTab.doc;
    const imageLine = doc.find((line) => line.text === "[image: Icona]");
    expect(imageLine).toBeDefined();
    const after = doc.find((line) => line.text.includes("Dopo"));
    expect(after?.text).toBe("Dopo");
    expect(doc.filter((line) => line.text === "").length).toBeLessThanOrEqual(2);
  });

  it("renders fragment anchors and comment links as plain text", async () => {
    const { app } = makeApp({
      loadPageImpl: async (url) => ({
        url,
        article: article({
          html: '<p>Testo <a href="#cComments">Commenti</a></p>',
          text: "Testo Commenti",
          links: [],
        }),
        usedHeadless: false,
      }),
    });
    await app.openUrl("https://ex.com/a");
    const rendered = app
      .render()
      .map((row) => row.text)
      .join("\n");
    expect(rendered).toContain("Commenti");
    expect(rendered).not.toContain("#cComments");
    expect(rendered).not.toContain("](#");
  });
});

describe("App loading feedback", () => {
  const strip = (text: string) => text.replaceAll("\x1b", "").replace(/\[[0-9;]*m/g, "");

  it("shows the spinner on the loading tab and not in the address bar", async () => {
    const deferred: { resolve: (value: LoadedPage) => void } = { resolve: () => {} };
    const { app } = makeApp({
      loadPageImpl: async () =>
        new Promise<LoadedPage>((resolve) => {
          deferred.resolve = resolve;
        }),
    });
    const pending = app.openUrl("https://ex.com/slow");
    expect(app.loading).toBe(true);
    expect(app.activeTab.loading).toBe(true);
    expect(app.activeTab.loadingUrl).toBe("https://ex.com/slow");
    const first = app.render();
    expect(first[0]?.text).not.toContain("Loading");
    expect(strip(first[0]?.text ?? "")).toContain("about:blank");
    expect(first[0]?.text).toContain("←");
    expect(strip(first[2]?.text ?? "")).toContain("⠋");
    app.tickSpinner();
    const second = app.render();
    expect(strip(second[2]?.text ?? "")).toContain("⠙");
    deferred.resolve({ url: "https://ex.com/slow", article: article(), usedHeadless: false });
    await pending;
    expect(app.loading).toBe(false);
    expect(app.activeTab.loading).toBe(false);
    expect(strip(app.render()[2]?.text ?? "")).not.toContain("⠋");
    expect(strip(app.render()[0]?.text ?? "")).toContain("https://ex.com/slow");
  });

  it("loads a background tab concurrently while another tab is loading", async () => {
    const resolvers = new Map<string, (page: LoadedPage) => void>();
    const { app } = makeApp({
      loadPageImpl: (url) =>
        new Promise<LoadedPage>((resolve) => {
          resolvers.set(url, resolve);
        }),
    });
    const resolve = (url: string, title: string) => {
      const fn = resolvers.get(url);
      if (fn === undefined) {
        throw new Error(`missing resolver for ${url}`);
      }
      fn({ url, article: article({ title }), usedHeadless: false });
      resolvers.delete(url);
    };
    const first = app.openUrl("https://slow.example/a");
    expect(app.activeTab.loading).toBe(true);
    app.handleKeys("t");
    app.handleKeys("\x1b");
    const second = app.openUrl("https://fast.example/b");
    expect(app.tabs).toHaveLength(2);
    expect(app.tabs[0]?.loading).toBe(true);
    expect(app.tabs[1]?.loading).toBe(true);
    const initial = app.render();
    expect(strip(initial[2]?.text ?? "").match(/⠋/g)?.length).toBe(2);
    expect(initial[0]?.text).not.toContain("Loading");
    expect(strip(initial[0]?.text ?? "")).toContain("about:blank");
    resolve("https://fast.example/b", "Fast B");
    await second;
    expect(app.activeTab.url).toBe("https://fast.example/b");
    expect(app.activeTab.title).toBe("Fast B");
    expect(app.activeTab.loading).toBe(false);
    expect(app.tabs[0]?.loading).toBe(true);
    const mid = strip(app.render()[2]?.text ?? "");
    expect(mid).toContain("⠋");
    expect(mid).toContain("Fast B");
    expect(strip(app.render()[0]?.text ?? "")).toContain("fast.example");
    await app.settle();
    resolve("https://slow.example/a", "Slow A");
    await first;
    expect(app.activeTab.url).toBe("https://fast.example/b");
    expect(app.tabs[0]?.url).toBe("https://slow.example/a");
    expect(app.tabs[0]?.title).toBe("Slow A");
    expect(app.tabs[0]?.loading).toBe(false);
    expect(strip(app.render()[2]?.text ?? "")).not.toContain("⠋");
  });

  it("keeps the latest same-tab navigation and ignores stale responses", async () => {
    const calls: Array<{ url: string; resolve: (page: LoadedPage) => void }> = [];
    const { app } = makeApp({
      loadPageImpl: (url) =>
        new Promise<LoadedPage>((resolve) => {
          calls.push({ url, resolve });
        }),
    });
    const first = app.openUrl("https://ex.com/one");
    const second = app.openUrl("https://ex.com/two");
    expect(calls.map((call) => call.url)).toEqual(["https://ex.com/one", "https://ex.com/two"]);
    expect(app.activeTab.loading).toBe(true);
    calls[1]?.resolve({
      url: "https://ex.com/two",
      article: article({ title: "Two" }),
      usedHeadless: false,
    });
    await second;
    expect(app.activeTab.url).toBe("https://ex.com/two");
    expect(app.activeTab.title).toBe("Two");
    expect(app.activeTab.loading).toBe(false);
    calls[0]?.resolve({
      url: "https://ex.com/one",
      article: article({ title: "One" }),
      usedHeadless: false,
    });
    await first;
    expect(app.activeTab.url).toBe("https://ex.com/two");
    expect(app.activeTab.title).toBe("Two");
    expect(app.activeTab.loading).toBe(false);
  });

  it("latest reload wins when two reloads overlap on the same tab", async () => {
    const deferred: Array<(page: LoadedPage) => void> = [];
    let calls = 0;
    const { app } = makeApp({
      loadPageImpl: (url) => {
        calls += 1;
        if (calls === 1) {
          return Promise.resolve({
            url,
            article: article({ title: "Initial" }),
            usedHeadless: false,
          });
        }
        return new Promise<LoadedPage>((resolve) => {
          deferred.push(resolve);
        });
      },
    });
    await app.openUrl("https://ex.com/a");
    expect(app.activeTab.title).toBe("Initial");
    app.handleKeys("r");
    app.handleKeys("r");
    expect(app.activeTab.loading).toBe(true);
    expect(deferred).toHaveLength(2);
    deferred[1]?.({
      url: "https://ex.com/a",
      article: article({ title: "Reload New" }),
      usedHeadless: false,
    });
    await app.settle();
    expect(app.activeTab.title).toBe("Reload New");
    expect(app.activeTab.loading).toBe(false);
    deferred[0]?.({
      url: "https://ex.com/a",
      article: article({ title: "Reload Old" }),
      usedHeadless: false,
    });
    await Promise.resolve();
    expect(app.activeTab.title).toBe("Reload New");
    expect(app.activeTab.loading).toBe(false);
  });

  it("closing a loading tab ignores its late response", async () => {
    const deferred: { resolve: (page: LoadedPage) => void } = { resolve: () => {} };
    const { app } = makeApp({
      loadPageImpl: () =>
        new Promise<LoadedPage>((resolve) => {
          deferred.resolve = resolve;
        }),
    });
    const pending = app.openUrl("https://ex.com/slow");
    app.handleKeys("t");
    app.handleKeys("\x1b");
    app.handleKeys("[");
    expect(app.activeTab.loading).toBe(true);
    app.handleKeys("w");
    expect(app.tabs).toHaveLength(1);
    deferred.resolve({ url: "https://ex.com/slow", article: article(), usedHeadless: false });
    await pending;
    expect(app.tabs).toHaveLength(1);
    expect(app.activeTab.url).toBe("");
    expect(app.activeTab.loading).toBe(false);
    expect(app.render()[0]?.text ?? "").not.toContain("Loading");
  });

  it("reports a background tab error only when that tab is active", async () => {
    const resolvers = new Map<
      string,
      { resolve: (page: LoadedPage) => void; reject: (error: Error) => void }
    >();
    const { app } = makeApp({
      loadPageImpl: (url) =>
        new Promise<LoadedPage>((resolve, reject) => {
          resolvers.set(url, { resolve, reject });
        }),
    });
    const slow = app.openUrl("https://slow.example/fail");
    app.handleKeys("t");
    app.handleKeys("\x1b");
    const fast = app.openUrl("https://fast.example/ok");
    resolvers.get("https://fast.example/ok")?.resolve({
      url: "https://fast.example/ok",
      article: article({ title: "Fast B" }),
      usedHeadless: false,
    });
    await fast;
    resolvers.get("https://slow.example/fail")?.reject(new Error("slow failed"));
    await slow;
    expect(app.status).not.toContain("slow failed");
    app.handleKeys("[");
    expect(app.status).toContain("slow failed");
  });
});

describe("App history snapshots", () => {
  it("restores back/forward from cached snapshots without refetching", async () => {
    const calls: string[] = [];
    const { app } = makeApp({
      height: 10,
      loadPageImpl: async (url) => {
        calls.push(url);
        return {
          url,
          article: article({ title: `T ${url}` }),
          usedHeadless: false,
        };
      },
    });
    await app.openUrl("https://ex.com/a");
    app.handleKeys("G");
    const scrollA = app.activeTab.scroll;
    expect(scrollA).toBeGreaterThan(0);
    await app.openUrl("https://ex.com/b");
    expect(calls).toEqual(["https://ex.com/a", "https://ex.com/b"]);
    app.handleKeys("b");
    await app.settle();
    expect(app.activeTab.url).toBe("https://ex.com/a");
    expect(app.activeTab.scroll).toBe(scrollA);
    expect(calls).toEqual(["https://ex.com/a", "https://ex.com/b"]);
    app.handleKeys("f");
    await app.settle();
    expect(app.activeTab.url).toBe("https://ex.com/b");
    expect(calls).toEqual(["https://ex.com/a", "https://ex.com/b"]);
    app.handleKeys("b");
    await app.settle();
    await app.openUrl("https://ex.com/c");
    app.handleKeys("f");
    await app.settle();
    expect(app.activeTab.url).toBe("https://ex.com/c");
  });
});

describe("App status bar chrome", () => {
  it("draws a separator above the status bar and shows navigation metadata", async () => {
    const { app } = makeApp({ width: 100, height: 20 });
    await app.openUrl("https://ex.com/a");
    const rows = app.render();
    const strip = (text: string) => text.replaceAll("\x1b", "").replace(/\[[0-9;]*m/g, "");
    expect(strip(rows[rows.length - 2]?.text ?? "")).toBe("─".repeat(100));
    const status = strip(rows[rows.length - 1]?.text ?? "");
    expect(status).toContain("tab 1/1");
    expect(status).toContain("1 link");
    expect(status).toContain("o open");
  });

  it("keeps hints visible alongside notices and adapts at narrow widths", async () => {
    const { app } = makeApp({
      width: 80,
      height: 20,
      loadPageImpl: async (url) => ({
        url,
        article: article(),
        usedHeadless: false,
        source: "mirror",
      }),
    });
    await app.openUrl("https://ex.com/a");
    const status = app
      .render()
      .at(-1)
      ?.text.replaceAll("\x1b", "")
      .replace(/\[[0-9;]*m/g, "")
      .trim();
    expect(status ?? "").toContain("Loaded via reader mirror");
    expect(status ?? "").toContain("? help");
    expect(status ?? "").toContain("mirror");
  });
});

describe("App clickable image placeholders", () => {
  it("opens the modal when clicking a collapsed placeholder of an undecodable image", async () => {
    const { app } = makeApp({
      protocol: "kitty",
      width: 80,
      height: 20,
      loadPageImpl: async (url) => ({
        url,
        article: article({
          html: '<p><img src="https://ex.com/icon.webp" alt="Icona"></p><p>Dopo</p>',
          text: "Dopo",
          images: [{ index: 1, alt: "Icona", url: "https://ex.com/icon.webp" }],
          links: [],
        }),
        usedHeadless: false,
      }),
      fetchImageImpl: async () => new TextEncoder().encode("<webp-bytes>"),
    });
    await app.openUrl("https://ex.com/a");
    await app.loadVisibleImages();
    const rows = app.render();
    const rowIndex = rows.findIndex((row) => row.text.includes("[image: Icona]"));
    expect(rowIndex).toBeGreaterThanOrEqual(2);
    app.handleKeys(`\x1b[<0;3;${rowIndex + 1}M\x1b[<0;3;${rowIndex + 1}m`);
    expect(app.mode).toBe("image");
    const modal = app.render();
    expect(modal.some((row) => row.text.includes("Icona"))).toBe(true);
    expect(modal.some((row) => row.text.includes("https://ex.com/icon.webp"))).toBe(true);
    expect(modal.some((row) => row.text.includes("could not be loaded"))).toBe(true);
    app.handleKeys("\x1b");
    expect(app.mode).toBe("normal");
  });
});

describe("App selection layout stability", () => {
  it("does not move text or image rows while selecting", async () => {
    const { app } = makeApp({
      protocol: "kitty",
      width: 80,
      height: 20,
      loadPageImpl: async (url) => ({
        url,
        article: article({
          html: `<p><img src="https://ex.com/i.png" alt="pic"></p><p>${"parola ".repeat(60)}</p>`,
          text: "parola ".repeat(60),
          images: [{ index: 1, alt: "pic", url: "https://ex.com/i.png" }],
          links: [],
        }),
        usedHeadless: false,
      }),
      fetchImageImpl: async () => testPng(),
    });
    await app.openUrl("https://ex.com/a");
    await app.loadVisibleImages();
    const strip = (text: string) => text.replaceAll("\x1b", "").replace(/\[[0-9;]*m/g, "");
    app.render();
    const before = app.render();
    app.handleKeys("\x1b[<0;3;5M");
    app.handleKeys("\x1b[<32;30;9M");
    const during = app.render();
    expect(during.map((row) => strip(row.text))).toEqual(before.map((row) => strip(row.text)));
    expect(during.map((row) => row.image)).toEqual(before.map((row) => row.image));
    expect(during.map((row) => row.col)).toEqual(before.map((row) => row.col));
  });
});

describe("App keyboard link focus", () => {
  function linkFocusApp() {
    return makeApp({
      height: 12,
      loadPageImpl: async (url) => ({
        url,
        article: article({
          html:
            '<p>Intro with <a href="https://ex.com/one">first link</a> then <a href="https://ex.com/two">second link</a>.</p><p>' +
            "filler words ".repeat(80) +
            '</p><p><a href="https://ex.com/three">third link</a></p>',
          text: "x",
          links: [
            { index: 1, text: "first link", url: "https://ex.com/one" },
            { index: 2, text: "second link", url: "https://ex.com/two" },
            { index: 3, text: "third link", url: "https://ex.com/three" },
          ],
        }),
        usedHeadless: false,
      }),
    }).app;
  }

  it("cycles links with Tab/Shift-Tab and highlights the focused one", async () => {
    const app = linkFocusApp();
    await app.openUrl("https://ex.com/a");
    app.handleKeys("\t");
    const first = app
      .render()
      .map((row) => row.text)
      .join("\n");
    expect(first).toContain("\x1b[1;7mfirst link");
    expect(first).not.toContain("\x1b[1;7msecond link");
    app.handleKeys("\t");
    const second = app
      .render()
      .map((row) => row.text)
      .join("\n");
    expect(second).toContain("\x1b[1;7msecond link");
    expect(second).not.toContain("\x1b[1;7mfirst link");
    app.handleKeys("\x1b[Z"); // Shift-Tab goes back
    expect(app.render().some((row) => row.text.includes("\x1b[1;7mfirst link"))).toBe(true);
    app.handleKeys("\x1b[Z"); // wraps to the last link
    expect(app.render().some((row) => row.text.includes("\x1b[1;7mthird link"))).toBe(true);
  });

  it("scrolls to a focused link far below and Enter follows it", async () => {
    const app = linkFocusApp();
    await app.openUrl("https://ex.com/a");
    expect(app.activeTab.scroll).toBe(0);
    app.handleKeys("\t\t\t"); // third link at the bottom
    expect(app.activeTab.scroll).toBeGreaterThan(0);
    const rendered = app.render();
    expect(rendered.some((row) => row.text.includes("\x1b[1;7mthird link"))).toBe(true);
    app.handleKeys("\r");
    await app.settle();
    expect(app.activeTab.url).toBe("https://ex.com/three");
  });

  it("Enter without a focused link does nothing", async () => {
    const app = linkFocusApp();
    await app.openUrl("https://ex.com/a");
    app.handleKeys("\r");
    await app.settle();
    expect(app.activeTab.url).toBe("https://ex.com/a");
  });
});

describe("App tab bar and thin scrollbar", () => {
  function titledApp() {
    return makeApp({
      width: 80,
      height: 20,
      loadPageImpl: async (url) => ({
        url,
        article: article({ title: `T ${url}` }),
        usedHeadless: false,
      }),
    }).app;
  }

  it("renders tabs in the strip row with the active one highlighted and clickable", async () => {
    const app = titledApp();
    await app.openUrl("https://ex.com/a");
    let strip = app.render()[2]?.text ?? "";
    expect(strip).toContain("1: T https://ex.com/a");
    expect(strip).toContain("\x1b[7m  1:");
    app.handleKeys("t");
    expect(app.mode).toBe("address");
    expect(app.render()[2]?.text).toContain("2: New tab");
    app.handleKeys("\x1b");
    await app.openUrl("https://ex.com/b");
    strip = app.render()[2]?.text ?? "";
    expect(strip).toContain("1: T https://ex.com/a");
    expect(strip).toContain("2: T https://ex.com/b");
    expect(strip).toContain("\x1b[7m  2:");
    expect(strip).toContain("\x1b[2m  1:");
    // click the first tab cell (row 1 -> y=2, column 0 -> x=1)
    app.handleKeys("\x1b[<0;2;3M\x1b[<0;2;3m");
    expect(app.activeTab.url).toBe("https://ex.com/a");
    expect(app.render()[2]?.text).toContain("\x1b[7m  1:");
  });

  it("draws a thin scrollbar on the right when the page is scrollable", async () => {
    const app = titledApp();
    await app.openUrl("https://ex.com/a");
    let rows = app.render();
    // viewport rows are 2..7 for height 20? viewport = height-4 = 16 -> rows 2..17
    expect(rows[4]?.bar).toContain("┃");
    expect(rows[17]?.bar).toContain("│");
    app.handleKeys("G");
    rows = app.render();
    expect(rows[17]?.bar).toContain("┃");
    expect(rows[4]?.bar).toContain("│");
  });

  it("hides the scrollbar when the page fits in the viewport", async () => {
    const { app } = makeApp({
      width: 80,
      height: 20,
      loadPageImpl: async (url) => ({
        url,
        article: article({ html: "<p>short</p>", text: "short" }),
        usedHeadless: false,
      }),
    });
    await app.openUrl("https://ex.com/a");
    expect(app.render()[4]?.bar).toBeUndefined();
  });
});

describe("App tab bar polish and marquee", () => {
  const stripAnsi = (text: string) => text.replaceAll("\x1b", "").replace(/\[[0-9;]*m/g, "");

  it("pads tabs and leaves a separator row before the content", async () => {
    const { app } = makeApp({ width: 80, height: 20 });
    await app.openUrl("https://ex.com/a");
    const rows = app.render();
    expect(stripAnsi(rows[1]?.text ?? "")).toBe("");
    const tabRow = rows[2]?.text ?? "";
    expect(tabRow.startsWith("\x1b[7m  ")).toBe(true);
    expect(tabRow).toContain("   \x1b[27m");
    expect(stripAnsi(rows[3]?.text ?? "")).toBe("─".repeat(80));
    expect(rows[4]?.text).toContain("Test Page");
  });

  it("scrolls a long active tab title as a slow marquee and stops for short titles", async () => {
    const { app } = makeApp({
      width: 40,
      height: 20,
      loadPageImpl: async (url) => ({
        url,
        article: article({ title: "T https://ex.com/very-long-page-title" }),
        usedHeadless: false,
      }),
    });
    const short = makeApp({
      width: 80,
      height: 20,
      loadPageImpl: async (url) => ({
        url,
        article: article({ title: "Short" }),
        usedHeadless: false,
      }),
    }).app;
    await app.openUrl("https://ex.com/a");
    await short.openUrl("https://ex.com/a");
    app.render();
    short.render();
    expect(short.advanceMarquee()).toBe(false);
    const first = stripAnsi(app.render()[2]?.text ?? "");
    expect(first).toContain("1: T https");
    expect(app.advanceMarquee()).toBe(true);
    expect(app.advanceMarquee()).toBe(true);
    expect(app.advanceMarquee()).toBe(true);
    const moved = stripAnsi(app.render()[2]?.text ?? "");
    expect(moved).not.toBe(first);
    expect(moved.length).toBeLessThanOrEqual(40);
  });
});

describe("App session restore and hover close", () => {
  const strip = (text: string) => text.replaceAll("\x1b", "").replace(/\[[0-9;]*m/g, "");

  it("remembers all tabs with urls, titles, history and scroll across restarts", async () => {
    const env = { XDG_STATE_HOME: mkdtempSync(join(tmpdir(), "scrynet-session-")) };
    const calls: string[] = [];
    const loader = async (url: string): Promise<LoadedPage> => {
      calls.push(url);
      return {
        url,
        article: article({ title: `T ${url}` }),
        usedHeadless: false,
      };
    };
    const first = makeApp({ env, loadPageImpl: loader }).app;
    await first.openUrl("https://ex.com/a1");
    await first.openUrl("https://ex.com/a2");
    first.handleKeys("t");
    first.handleKeys("\x1b");
    await first.openUrl("https://ex.com/b");
    const session = loadSession(env, "/home/u");
    expect(session.tabs.map((tab) => tab.url)).toEqual(["https://ex.com/a2", "https://ex.com/b"]);
    expect(session.tabs[0]?.history).toEqual(["https://ex.com/a1", "https://ex.com/a2"]);
    expect(session.active).toBe(1);

    calls.length = 0;
    const second = makeApp({ env, loadPageImpl: loader }).app;
    await second.restoreSession(loadSession(env, "/home/u"));
    expect(second.tabs.map((tab) => tab.url)).toEqual(["https://ex.com/a2", "https://ex.com/b"]);
    expect(second.activeTab.url).toBe("https://ex.com/b");
    expect(calls).toEqual(["https://ex.com/b"]);
    // switch to the lazy tab: loads a2, then history back reaches a1
    second.handleKeys("[");
    await second.settle();
    expect(second.activeTab.url).toBe("https://ex.com/a2");
    expect(calls).toEqual(["https://ex.com/b", "https://ex.com/a2"]);
    second.handleKeys("b");
    await second.settle();
    expect(second.activeTab.url).toBe("https://ex.com/a1");
  });

  it("shows an × button on tab hover and closes that tab when clicked", async () => {
    const env = { XDG_STATE_HOME: mkdtempSync(join(tmpdir(), "scrynet-hover-")) };
    const app = makeApp({
      env,
      width: 80,
      height: 20,
      loadPageImpl: async (url) => ({
        url,
        article: article({ title: `T ${url}` }),
        usedHeadless: false,
      }),
    }).app;
    await app.openUrl("https://ex.com/a");
    app.handleKeys("t");
    app.handleKeys("\x1b");
    await app.openUrl("https://ex.com/b");
    app.render();
    expect(strip(app.render()[2]?.text ?? "")).not.toContain("×");
    app.handleKeys("\x1b[<35;4;3M"); // hover over first tab cell
    const hovered = app.render()[2]?.text ?? "";
    expect(hovered).toContain("×");
    expect(strip(hovered)).toContain(" × ");
    app.handleKeys("\x1b[<35;37;3M"); // hover the active tab (cell 2 starts at col 29)
    app.handleKeys("\x1b[<35;55;3M"); // hover its × padding (close zone)
    const activeHover = app.render()[2]?.text ?? "";
    expect(activeHover).toContain("\x1b[1;4m×\x1b[24;22m \x1b[27m");
    expect(activeHover).not.toContain("×\x1b[0m");
    app.handleKeys("\x1b[<35;28;3M"); // hover the × at the end of the first cell
    expect(app.render()[2]?.text).toContain("\x1b[1;4m×");
    app.handleKeys("\x1b[<0;28;3M\x1b[<0;28;3m");
    expect(app.tabs).toHaveLength(1);
    expect(app.activeTab.url).toBe("https://ex.com/b");
    app.handleKeys("\x1b[<35;3;5M"); // move away
    expect(strip(app.render()[2]?.text ?? "")).not.toContain("×");
  });

  it("advances the marquee slowly with accumulated smooth ticks", async () => {
    const { app } = makeApp({
      width: 40,
      height: 20,
      loadPageImpl: async (url) => ({
        url,
        article: article({ title: "T https://ex.com/very-long-page-title" }),
        usedHeadless: false,
      }),
    });
    await app.openUrl("https://ex.com/a");
    app.render();
    expect(app.tickMarquee(100)).toBe(false);
    expect(app.tickMarquee(100)).toBe(false);
    expect(app.tickMarquee(100)).toBe(false); // 300ms < 320ms step
    expect(app.tickMarquee(50)).toBe(true); // 350ms crosses one step
  });
});

describe("App tab strip plus button", () => {
  const strip = (text: string) => text.replaceAll("\x1b", "").replace(/\[[0-9;]*m/g, "");

  it("shows a clickable + button and no duplicate horizontal line on the tab row", async () => {
    const { app } = makeApp({ width: 80, height: 20 });
    await app.openUrl("https://ex.com/a");
    const row = app.render()[2]?.text ?? "";
    const plain = strip(row);
    expect(plain).toContain("+");
    expect(plain).not.toContain("─");
    const plusX = plain.indexOf("+") + 1;
    app.handleKeys(`\x1b[<35;${plusX};3M`); // hover +
    expect(app.render()[2]?.text).toContain("\x1b[7m  +  \x1b[27m");
    app.handleKeys(`\x1b[<0;${plusX};3M\x1b[<0;${plusX};3m`);
    expect(app.tabs).toHaveLength(2);
    expect(app.mode).toBe("address");
  });
});

describe("App linked image Tab focus", () => {
  it("focuses a linked image with Tab, highlights its placeholder, scrolls it into view and Enter follows", async () => {
    let calls = 0;
    const app = makeApp({
      height: 12,
      width: 80,
      protocol: "kitty",
      loadPageImpl: async (url) => {
        calls += 1;
        if (url.endsWith("/photo-page")) {
          return { url, article: article({ title: "Photo Page" }), usedHeadless: false };
        }
        return {
          url,
          article: article({
            title: "Gallery",
            html: `<p>${"filler words ".repeat(80)}</p><p><a href="https://ex.com/photo-page"><img src="https://ex.com/photo.png" alt="Photo"></a></p>`,
            text: "filler",
            links: [{ index: 1, text: "Photo", url: "https://ex.com/photo-page" }],
            images: [{ index: 1, alt: "Photo", url: "https://ex.com/photo.png" }],
          }),
          usedHeadless: false,
        };
      },
      fetchImageImpl: async () => testPng(),
    }).app;
    await app.openUrl("https://ex.com/a");
    expect(app.activeTab.scroll).toBe(0);
    app.handleKeys("\t");
    expect(app.activeTab.scroll).toBeGreaterThan(0);
    const rows = app.render();
    const focused = rows.find(
      (row) => row.text.includes("[image: Photo]") && row.text.includes("\x1b[1;7m"),
    );
    expect(focused).toBeDefined();
    expect(focused?.image).toBeNull();
    const before = calls;
    app.handleKeys("\r");
    await app.settle();
    expect(calls).toBe(before + 1);
    expect(app.activeTab.url).toBe("https://ex.com/photo-page");
  });

  it("keeps mouse click opening the image modal for linked images", async () => {
    const app = makeApp({
      protocol: "kitty",
      width: 80,
      height: 20,
      loadPageImpl: async (url) => ({
        url,
        article: article({
          title: "Gallery",
          html: '<p><a href="https://ex.com/photo-page"><img src="https://ex.com/photo.png" alt="Photo"></a></p>',
          text: "Photo",
          links: [{ index: 1, text: "Photo", url: "https://ex.com/photo-page" }],
          images: [{ index: 1, alt: "Photo", url: "https://ex.com/photo.png" }],
        }),
        usedHeadless: false,
      }),
      fetchImageImpl: async () => testPng(),
    }).app;
    await app.openUrl("https://ex.com/a");
    const imageRow = app.render().findIndex((row) => row.image !== null);
    expect(imageRow).toBeGreaterThanOrEqual(4);
    app.handleKeys(`\x1b[<0;3;${imageRow + 1}M\x1b[<0;3;${imageRow + 1}m`);
    expect(app.mode).toBe("image");
    expect(app.activeTab.url).toBe("https://ex.com/a");
  });
});

describe("App site label and toolbar hover", () => {
  const strip = (text: string) => text.replaceAll("\x1b", "").replace(/\[[0-9;]*m/g, "");
  const COLOR_SGR = new RegExp(
    `${String.fromCharCode(27)}\\[(?:3[0-7]|9[0-7]|38;|48;|39m|49m)[0-9;]*m`,
  );

  it("shows the stripped site name, navigates to the site root on click and hides it on blank", async () => {
    const loads: string[] = [];
    const env = { XDG_STATE_HOME: mkdtempSync(join(tmpdir(), "scrynet-site-")) };
    const { app } = makeApp({
      env,
      loadPageImpl: async (url) => {
        loads.push(url);
        return { url, article: article({ title: `T ${url}` }), usedHeadless: false };
      },
    });
    expect(strip(app.render()[0]?.text ?? "")).not.toContain("ex.com");
    await app.openUrl("http://www.ex.com:8080/a/b");
    const row = strip(app.render()[0]?.text ?? "");
    const iconStart = row.lastIndexOf("⌂");
    const nameStart = row.lastIndexOf("ex.com");
    expect(iconStart).toBeGreaterThanOrEqual(0);
    expect(nameStart).toBe(iconStart + 2);
    expect(row.slice(iconStart)).toMatch(/^⌂ ex\.com/);
    expect(row).toContain("⚙");
    expect(row).not.toContain("[settings]");
    app.handleKeys(`\x1b[<0;${iconStart + 1};1M\x1b[<0;${iconStart + 1};1m`);
    await app.settle();
    expect(app.activeTab.url).toBe("http://www.ex.com:8080/");
    expect(loads.at(-1)).toBe("http://www.ex.com:8080/");
    await app.openUrl("http://www.ex.com:8080/other");
    const row2 = strip(app.render()[0]?.text ?? "");
    const nameStart2 = row2.lastIndexOf("ex.com");
    app.handleKeys(`\x1b[<0;${nameStart2 + 1};1M\x1b[<0;${nameStart2 + 1};1m`);
    await app.settle();
    expect(app.activeTab.url).toBe("http://www.ex.com:8080/");
  });

  it("keeps truncated top bar hit cells aligned for site and settings", async () => {
    const { app } = makeApp({
      width: 30,
      height: 16,
      loadPageImpl: async (url) => ({
        url,
        article: article({ title: `A very long page title ${"with words ".repeat(10)}` }),
        usedHeadless: false,
      }),
    });
    await app.openUrl("https://www.verylongsite.com/a/very/long/path?x=1");
    const plain = strip(app.render()[0]?.text ?? "");
    expect(plain.length).toBe(30);
    const siteStart = plain.lastIndexOf("verylongsite");
    expect(siteStart).toBeGreaterThanOrEqual(12);
    expect(plain.at(-1)).toBe("⚙");
    app.handleKeys(`\x1b[<35;${siteStart + 1};1M`);
    expect(app.render()[0]?.text).toContain("\x1b[1;7m");
    app.handleKeys(`\x1b[<0;${siteStart + 1};1M\x1b[<0;${siteStart + 1};1m`);
    await app.settle();
    expect(app.activeTab.url).toBe("https://www.verylongsite.com/");
    const settingsStart = strip(app.render()[0]?.text ?? "").lastIndexOf("⚙");
    expect(settingsStart).toBe(29);
    app.handleKeys(`\x1b[<35;${settingsStart + 1};1M`);
    expect(app.render()[0]?.text).toContain("\x1b[1;7m⚙\x1b[0m");
  });

  it("aligns home and gear icons at 30, 40, 50 and 80 columns", async () => {
    for (const width of [30, 40, 50, 80]) {
      const { app } = makeApp({
        width,
        height: 16,
        loadPageImpl: async (url) => ({
          url,
          article: article({ title: `A long title ${"with words ".repeat(8)}` }),
          usedHeadless: false,
        }),
      });
      await app.openUrl("https://www.example.org/a/very/long/path");
      const plain = strip(app.render()[0]?.text ?? "");
      expect(plain.length).toBe(width);
      expect(plain.endsWith("⚙")).toBe(true);
      const iconStart = plain.lastIndexOf("⌂");
      expect(iconStart).toBeGreaterThanOrEqual(12);
      const hover = `\x1b[<35;${iconStart + 1};1M`;
      app.handleKeys(hover);
      expect(app.render()[0]?.text).toContain("\x1b[1;7m");
      const press = `\x1b[<0;${iconStart + 1};1M\x1b[<0;${iconStart + 1};1m`;
      app.handleKeys(press);
      await app.settle();
      expect(app.activeTab.url).toBe("https://www.example.org/");
    }
  });

  it("updates the site name when switching tabs", async () => {
    const { app } = makeApp({
      loadPageImpl: async (url) => ({
        url,
        article: article({ title: `T ${url}` }),
        usedHeadless: false,
      }),
    });
    await app.openUrl("https://dout.dev/post");
    expect(strip(app.render()[0]?.text ?? "")).toContain("dout.dev");
    app.handleKeys("t");
    app.handleKeys("\x1b");
    await app.openUrl("https://www.adnkronos.com/x");
    expect(strip(app.render()[0]?.text ?? "")).toContain("adnkronos.com");
    expect(strip(app.render()[0]?.text ?? "")).not.toContain("dout.dev");
    app.handleKeys("[");
    expect(strip(app.render()[0]?.text ?? "")).toContain("dout.dev");
  });

  it("tracks hover on every toolbar control and clears on mouse leave", async () => {
    const { app } = makeApp({
      loadPageImpl: async (url) => ({
        url,
        article: article({ title: `T ${url}` }),
        usedHeadless: false,
      }),
    });
    await app.openUrl("https://ex.com/a");
    await app.openUrl("https://ex.com/b");
    await app.openUrl("https://ex.com/c");
    app.handleKeys("b"); // back to /b: back and forward both enabled
    await app.settle();
    const row = () => app.render()[0]?.text ?? "";
    expect(row()).toContain("\x1b[2m ←  \x1b[22m".length > 0 ? "\x1b[22m" : "");
    const plain = strip(row());
    const siteStart = plain.lastIndexOf("ex.com");
    const iconStart = plain.lastIndexOf("⌂");
    const settingsStart = plain.lastIndexOf("⚙");
    expect(siteStart).toBeGreaterThan(iconStart);
    expect(settingsStart).toBe(plain.length - 1);
    const hover = (col: number) => app.handleKeys(`\x1b[<35;${col + 1};1M`);
    hover(0);
    expect(row()).toContain("\x1b[1;7m ←  \x1b[0m");
    hover(4);
    expect(row()).toContain("\x1b[1;7m →  \x1b[0m");
    expect(row()).not.toContain("\x1b[1;7m ←  \x1b[0m");
    hover(8);
    expect(row()).toContain("\x1b[1;7m ↻  \x1b[0m");
    hover(iconStart);
    expect(row()).toContain("\x1b[1;7m⌂ ex.com\x1b[0m");
    hover(siteStart);
    expect(row()).toContain("\x1b[1;7m⌂ ex.com\x1b[0m");
    hover(settingsStart);
    expect(row()).toContain("\x1b[1;7m⚙\x1b[0m");
    app.handleKeys("\x1b[<35;1;3M"); // mouse leave to tab row
    expect(row()).not.toContain("\x1b[1;7m");
  });

  it("keeps disabled toolbar buttons dim and inert on hover", async () => {
    const { app } = makeApp();
    await app.openUrl("https://ex.com/a");
    app.render();
    app.handleKeys("\x1b[<35;1;1M"); // back disabled
    let row = app.render()[0]?.text ?? "";
    expect(row).toContain("\x1b[2m ←  \x1b[22m");
    expect(row).not.toContain("\x1b[1;7m ← ");
    app.handleKeys("\x1b[<35;5;1M"); // forward disabled
    row = app.render()[0]?.text ?? "";
    expect(row).toContain("\x1b[2m →  \x1b[22m");
    expect(row).not.toContain("\x1b[1;7m → ");
  });

  it("applies ansi and brand themes to chrome, content and status without color in mono", async () => {
    const env = { XDG_STATE_HOME: mkdtempSync(join(tmpdir(), "scrynet-theme-")) };
    const { app } = makeApp({
      env,
      width: 80,
      height: 20,
      loadPageImpl: async (url) => ({
        url,
        article: article({
          html: `<h1>Heading</h1><p><a href="https://ex.com/next">next link</a></p><p>${"word ".repeat(80)}</p>`,
          text: "word ".repeat(80),
          links: [{ index: 1, text: "next link", url: "https://ex.com/next" }],
        }),
        usedHeadless: false,
      }),
    });
    await app.openUrl("https://ex.com/a");
    const mono = app
      .render()
      .map((item) => item.text)
      .join("\n");
    expect(app.theme).toBe("mono");
    expect(mono).not.toMatch(COLOR_SGR);
    app.handleKeys("s");
    expect(app.mode).toBe("settings");
    app.handleKeys("\x1b[C");
    expect(app.theme).toBe("ansi");
    const ansiOverlay = app.render();
    const ansi = ansiOverlay.map((item) => item.text).join("\n");
    expect(ansi).toMatch(COLOR_SGR);
    expect(ansiOverlay[0]?.text).toContain("\x1b[92m"); // site/settings/brand chrome
    expect(ansiOverlay.at(-1)?.text).toMatch(COLOR_SGR);
    app.handleKeys("\x1b");
    const ansiContent = app
      .render()
      .map((item) => item.text)
      .join("\n");
    expect(ansiContent).toContain("\x1b[96m"); // link accent
    expect(ansiContent).toContain("\x1b[92m"); // heading accent
    app.handleKeys("s");
    app.handleKeys("3");
    expect(app.theme).toBe("brand");
    app.handleKeys("\x1b");
    const brandRows = app.render();
    const brand = brandRows.map((item) => item.text).join("\n");
    expect(brand).toContain("\x1b[38;2;102;245;163m");
    expect(brand).toContain("\x1b[48;2;36;77;57m"); // active tab selected surface
    expect(brand).toContain("\x1b[48;2;16;27;22m"); // status panel surface
    expect(brandRows[0]?.text).toContain("38;2;102;245;163m");
    expect(app.mode).toBe("normal");
  });
});

describe("App settings and theme persistence", () => {
  const strip = (text: string) => text.replaceAll("\x1b", "").replace(/\[[0-9;]*m/g, "");
  const COLOR_SGR = new RegExp(
    `${String.fromCharCode(27)}\\[(?:3[0-7]|9[0-7]|38;|48;|39m|49m)[0-9;]*m`,
  );

  it("opens settings button with mouse, selects themes by click/keyboard and Esc closes", async () => {
    const env = { XDG_STATE_HOME: mkdtempSync(join(tmpdir(), "scrynet-settings-")) };
    const { app } = makeApp({ env });
    await app.openUrl("https://ex.com/a");
    const top = strip(app.render()[0]?.text ?? "");
    const settingsStart = top.lastIndexOf("⚙");
    expect(settingsStart).toBeGreaterThanOrEqual(0);
    app.handleKeys(`\x1b[<0;${settingsStart + 1};1M\x1b[<0;${settingsStart + 1};1m`);
    expect(app.mode).toBe("settings");
    const rows = app.render();
    expect(rows.some((row) => strip(row.text).includes("Theme: mono"))).toBe(true);
    expect(rows.some((row) => strip(row.text).includes("1. mono"))).toBe(true);
    app.handleKeys("\x1b");
    expect(app.mode).toBe("normal");
    app.handleKeys("s");
    app.handleKeys("\x1b[C"); // ansi
    expect(app.themePreference).toBe("ansi");
    app.handleKeys("\x1b[C"); // brand
    expect(app.themePreference).toBe("brand");
    app.handleKeys("\x1b[D"); // ansi
    expect(app.themePreference).toBe("ansi");
    app.handleKeys("1");
    expect(app.themePreference).toBe("mono");
    // mouse select an option
    const optionRow = app.render().findIndex((row) => strip(row.text).includes("2. ansi"));
    expect(optionRow).toBeGreaterThan(0);
    app.handleKeys(`\x1b[<0;3;${optionRow + 1}M\x1b[<0;3;${optionRow + 1}m`);
    expect(app.themePreference).toBe("ansi");
  });

  it("persists the chosen theme across restarts with 0600 settings file", async () => {
    const env = { XDG_STATE_HOME: mkdtempSync(join(tmpdir(), "scrynet-persist-")) };
    const first = makeApp({ env }).app;
    first.handleKeys("s");
    first.handleKeys("2");
    expect(first.themePreference).toBe("ansi");
    const { statSync, readFileSync } = await import("node:fs");
    const file = join(env.XDG_STATE_HOME, "scrynet", "settings.json");
    expect(JSON.parse(readFileSync(file, "utf8"))).toMatchObject({ theme: "ansi" });
    expect(statSync(file).mode & 0o777).toBe(0o600);
    const second = makeApp({ env }).app;
    expect(second.themePreference).toBe("ansi");
    expect(second.theme).toBe("ansi");
    expect(
      makeApp({ env: { XDG_STATE_HOME: mkdtempSync(join(tmpdir(), "scrynet-default-")) } }).app
        .theme,
    ).toBe("mono");
  });

  it("forces mono under NO_COLOR and TERM=dumb even with persisted ansi/brand", async () => {
    const env = { XDG_STATE_HOME: mkdtempSync(join(tmpdir(), "scrynet-nocolor-")) };
    const first = makeApp({ env }).app;
    first.handleKeys("s");
    first.handleKeys("3");
    expect(first.themePreference).toBe("brand");
    for (const override of [{ NO_COLOR: "1" }, { TERM: "dumb" }]) {
      const forcedEnv = { XDG_STATE_HOME: env.XDG_STATE_HOME, ...override };
      const forced = makeApp({ env: forcedEnv }).app;
      expect(forced.theme).toBe("mono");
      expect(forced.themePreference).toBe("brand");
      await forced.openUrl("https://ex.com/a");
      forced.handleKeys("s");
      const rows = forced.render();
      expect(rows.map((row) => row.text).join("\n")).not.toMatch(COLOR_SGR);
    }
  });
});

describe("Expanded settings overlay and live effects", () => {
  const strip = (text: string) => text.replaceAll("\x1b", "").replace(/\[[0-9;]*m/g, "");
  const colorSgr = () =>
    new RegExp(`${String.fromCharCode(27)}\\[(?:3[0-7]|9[0-7]|38;|48;|39m|49m)[0-9;]*m`);

  function openSettings(app: ReturnType<typeof makeApp>["app"]): void {
    app.handleKeys("s");
    expect(app.mode).toBe("settings");
  }

  function moveDown(app: ReturnType<typeof makeApp>["app"], count: number): void {
    for (let index = 0; index < count; index += 1) {
      app.handleKeys("\x1b[B");
    }
  }

  it("renders sectioned rows with selection, values, descriptions and navigation/scroll", async () => {
    const { app } = makeApp({ width: 80, height: 12 });
    await app.openUrl("https://ex.com/a");
    openSettings(app);
    const first = app
      .render()
      .map((row) => strip(row.text))
      .join("\n");
    expect(first).toContain("Appearance");
    expect(first).toContain("Theme: mono");
    expect(first).toContain("stop marquee, spinner and splash animation");
    expect(app.render().some((row) => row.text.includes("\x1b[1;7m"))).toBe(true);
    moveDown(app, 3);
    expect(
      strip(
        app
          .render()
          .map((row) => row.text)
          .join("\n"),
      ),
    ).toContain("Images: auto");
    app.handleKeys("\x1b[6~"); // PgDn
    app.handleKeys("\x1b[F"); // End
    const endView = strip(
      app
        .render()
        .map((row) => row.text)
        .join("\n"),
    );
    expect(endView).toContain("Privacy");
    expect(endView).toContain("Clear session on exit");
    app.handleKeys("\x1b[H"); // Home
    expect(
      strip(
        app
          .render()
          .map((row) => row.text)
          .join("\n"),
      ),
    ).toContain("Theme: mono");
    moveDown(app, 16); // Reset settings row
    expect(
      strip(
        app
          .render()
          .map((row) => row.text)
          .join("\n"),
      ),
    ).toContain("Reset settings");
    app.handleKeys("\x1b[H");
    // mouse select Images row (cycle auto -> off)
    moveDown(app, 3);
    const rows = app.render();
    const imageRow = rows.findIndex((row) => strip(row.text).includes("Images:"));
    expect(imageRow).toBeGreaterThanOrEqual(4);
    app.handleKeys(`\x1b[<0;4;${imageRow + 1}M\x1b[<0;4;${imageRow + 1}m`);
    expect(app.settings.images).toBe("off");
    app.handleKeys("\x1b");
    expect(app.mode).toBe("normal");
  });

  it("line width changes content measure and reflows immediately", async () => {
    const { app } = makeApp({
      width: 130,
      height: 20,
      loadPageImpl: async (url) => ({
        url,
        article: article({ html: `<p>${"long content words ".repeat(50)}</p>`, text: "x" }),
        usedHeadless: false,
      }),
    });
    await app.openUrl("https://ex.com/a");
    const beforeMax = Math.max(...app.activeTab.doc.map((line) => line.text.length));
    expect(beforeMax).toBeLessThanOrEqual(88);
    openSettings(app);
    moveDown(app, 1); // Line width
    app.handleKeys("\x1b[C"); // 88 -> 120
    expect(app.settings.lineWidth).toBe(120);
    const after = app.activeTab.doc.map((line) => line.text.length);
    expect(Math.max(...after)).toBeGreaterThan(88);
    expect(Math.max(...after)).toBeLessThanOrEqual(120);
    app.handleKeys("\x1b[C"); // 120 -> full
    expect(app.settings.lineWidth).toBe("full");
  });

  it("images off skips fetch and rendering and keeps placeholders", async () => {
    const env = { XDG_STATE_HOME: mkdtempSync(join(tmpdir(), "scrynet-img-off-")) };
    saveSettings({ ...defaultSettings(), images: "off" }, env, "/home/u");
    const fetchImage = vi.fn(async () => testPng());
    const { app } = makeApp({
      env,
      protocol: "kitty",
      width: 80,
      height: 20,
      fetchImageImpl: fetchImage as unknown as (url: string) => Promise<Uint8Array>,
      loadPageImpl: async (url) => ({
        url,
        article: article({
          html: '<p><img src="https://ex.com/i.png" alt="pic"></p><p>text</p>',
          text: "text",
          images: [{ index: 1, alt: "pic", url: "https://ex.com/i.png" }],
        }),
        usedHeadless: false,
      }),
    });
    await app.openUrl("https://ex.com/a");
    await app.loadVisibleImages();
    expect(fetchImage).not.toHaveBeenCalled();
    const rendered = app.render();
    expect(rendered.some((row) => row.image !== null)).toBe(false);
    expect(rendered.some((row) => strip(row.text).includes("[image: pic]"))).toBe(true);
    expect(app.activeTab.doc.some((line) => line.style === "image")).toBe(true);
  });

  it("reduced motion disables marquee and spinner animation", async () => {
    const env = { XDG_STATE_HOME: mkdtempSync(join(tmpdir(), "scrynet-motion-")) };
    saveSettings({ ...defaultSettings(), reducedMotion: true }, env, "/home/u");
    const deferred: { resolve: (page: LoadedPage) => void } = { resolve: () => {} };
    const { app } = makeApp({
      env,
      width: 40,
      height: 20,
      loadPageImpl: async () =>
        new Promise<LoadedPage>((resolve) => {
          deferred.resolve = resolve;
        }),
    });
    const pending = app.openUrl("https://ex.com/slow");
    expect(app.reducedMotion).toBe(true);
    const first = strip(app.render()[2]?.text ?? "");
    expect(first).toContain("⠋");
    app.tickSpinner();
    const second = strip(app.render()[2]?.text ?? "");
    expect(second).toContain("⠋");
    expect(app.advanceMarquee()).toBe(false);
    expect(app.tickMarquee(1000)).toBe(false);
    deferred.resolve({
      url: "https://ex.com/slow",
      article: article({ title: "A long title ".repeat(10) }),
      usedHeadless: false,
    });
    await pending;
  });

  it("startPage opens on new tab and restoreSession false is persisted", async () => {
    const env = { XDG_STATE_HOME: mkdtempSync(join(tmpdir(), "scrynet-start-")) };
    saveSettings(
      { ...defaultSettings(), startPage: "https://start.example/home", restoreSession: false },
      env,
      "/home/u",
    );
    const loads: string[] = [];
    const { app } = makeApp({
      env,
      loadPageImpl: async (url) => {
        loads.push(url);
        return { url, article: article({ title: `T ${url}` }), usedHeadless: false };
      },
    });
    expect(app.settings.startPage).toBe("https://start.example/home");
    expect(app.settings.restoreSession).toBe(false);
    app.handleKeys("t");
    await app.settle();
    expect(loads).toContain("https://start.example/home");
    expect(app.activeTab.url).toBe("https://start.example/home");
    expect(app.tabs).toHaveLength(2);
  });

  it("uses duckduckgo, google and none search engines for non-URL address input", async () => {
    const loads: string[] = [];
    const env = { XDG_STATE_HOME: mkdtempSync(join(tmpdir(), "scrynet-search-")) };
    const { app } = makeApp({
      env,
      loadPageImpl: async (url) => {
        loads.push(url);
        return { url, article: article({ title: "S" }), usedHeadless: false };
      },
    });
    app.handleKeys("ohello world\r");
    await app.settle();
    expect(loads.at(-1)).toBe("https://duckduckgo.com/?q=hello%20world");
    app.handleKeys("s");
    moveDown(app, 6); // Search engine
    app.handleKeys("\x1b[C"); // duckduckgo -> google
    app.handleKeys("\x1b");
    app.handleKeys("ohello world\r");
    await app.settle();
    expect(loads.at(-1)).toBe("https://www.google.com/search?q=hello%20world");
    app.handleKeys("s");
    moveDown(app, 6);
    app.handleKeys("\x1b[C"); // google -> none
    app.handleKeys("\x1b");
    const count = loads.length;
    app.handleKeys("ojust words\r");
    await app.settle();
    expect(loads).toHaveLength(count);
    expect(app.status).toContain("Not a URL");
  });

  it("network settings override effective config live and on reload", async () => {
    const env = { XDG_STATE_HOME: mkdtempSync(join(tmpdir(), "scrynet-network-")) };
    const configs: ScrynetConfig[] = [];
    const make = () =>
      makeApp({
        env,
        loadPageImpl: async (url, config) => {
          configs.push(config as ScrynetConfig);
          return { url, article: article({ title: "N" }), usedHeadless: false };
        },
      }).app;
    const app = make();
    await app.openUrl("https://ex.com/a");
    expect(configs.at(-1)?.fetch.timeoutMs).toBe(15000);
    openSettings(app);
    moveDown(app, 7); // Headless
    app.handleKeys(" "); // off
    moveDown(app, 1); // Reader mirror (default off) -> on then off
    app.handleKeys(" ");
    app.handleKeys(" ");
    moveDown(app, 1); // Timeout 15s -> 30s
    app.handleKeys("\x1b[C");
    moveDown(app, 1); // Rate limit 1s -> off
    app.handleKeys("\x1b[C");
    moveDown(app, 1); // Cache TTL 1h -> 24h
    app.handleKeys("\x1b[C");
    expect(app.settings).toMatchObject({
      headless: false,
      mirror: false,
      timeoutPreset: "30s",
      rateLimitPreset: "off",
      cacheTtlPreset: "24h",
    });
    app.handleKeys("\x1b");
    await app.openUrl("https://ex.com/b");
    expect(configs.at(-1)).toMatchObject({
      headless: { enabled: false },
      mirror: { enabled: false },
      fetch: { timeoutMs: 30000, rateLimitPerHostMs: 0, cacheTtlSeconds: 86400 },
    });
    const reloaded = make();
    await reloaded.openUrl("https://ex.com/c");
    expect(configs.at(-1)).toMatchObject({
      headless: { enabled: false },
      mirror: { enabled: false },
      fetch: { timeoutMs: 30000, rateLimitPerHostMs: 0, cacheTtlSeconds: 86400 },
    });
  });

  it("seeds settings from config.json defaults when settings file is absent", async () => {
    const env = { XDG_STATE_HOME: mkdtempSync(join(tmpdir(), "scrynet-cfg-seed-")) };
    const config = parseConfig({
      fetch: { timeoutMs: 5000, rateLimitPerHostMs: 250, cacheTtlSeconds: 900 },
      headless: { enabled: false },
      mirror: { enabled: false },
    });
    const { app } = makeApp({ env, config });
    expect(app.settings).toMatchObject({
      headless: false,
      mirror: false,
      timeoutPreset: "5s",
      rateLimitPreset: "250ms",
      cacheTtlPreset: "15m",
    });
  });

  it("data actions clear cache, history, bookmarks, session and reset settings", async () => {
    const env = { XDG_STATE_HOME: mkdtempSync(join(tmpdir(), "scrynet-data-")) };
    const { app } = makeApp({
      env,
      loadPageImpl: async (url) => ({
        url,
        article: article({ title: "Data Page" }),
        usedHeadless: false,
      }),
    });
    await app.openUrl("https://ex.com/a");
    app.handleKeys("m");
    saveSession(
      {
        tabs: [
          {
            url: "https://ex.com/a",
            title: "Data Page",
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
    writeFileSync(join(cacheDir, "cached.json"), "{}");
    app.handleKeys("s");
    moveDown(app, 12); // Clear cache
    app.handleKeys(" "); // first press asks for confirmation
    expect(app.status).toContain("confirm");
    app.handleKeys(" "); // confirm
    expect(existsSync(cacheDir)).toBe(false);
    expect(app.status).toContain("Cache cleared");
    moveDown(app, 1); // Clear history
    app.handleKeys(" ");
    app.handleKeys(" ");
    expect(loadHistory(env, "/home/u")).toEqual([]);
    expect(app.status).toContain("History cleared");
    moveDown(app, 1); // Clear bookmarks
    app.handleKeys(" ");
    app.handleKeys(" ");
    expect(loadBookmarks(env, "/home/u")).toEqual([]);
    expect(app.status).toContain("Bookmarks cleared");
    moveDown(app, 1); // Clear session
    app.handleKeys(" ");
    app.handleKeys(" ");
    expect(loadSession(env, "/home/u")).toEqual({ tabs: [], active: 0 });
    expect(app.tabs).toHaveLength(1);
    expect(app.activeTab.url).toBe("");
    expect(app.status).toContain("Session cleared");
    moveDown(app, 1); // Reset settings
    app.handleKeys(" ");
    app.handleKeys(" ");
    expect(existsSync(join(env.XDG_STATE_HOME, "scrynet", "settings.json"))).toBe(false);
    expect(app.settings.theme).toBe("mono");
    expect(app.settings.lineWidth).toBe(88);
    expect(app.status).toContain("Settings reset");
  });

  it("edits startPage in the settings overlay and supports NO_COLOR mono", async () => {
    const env = {
      XDG_STATE_HOME: mkdtempSync(join(tmpdir(), "scrynet-start-edit-")),
      NO_COLOR: "1",
    };
    saveSettings({ ...defaultSettings(), theme: "brand" }, env, "/home/u");
    const { app } = makeApp({ env });
    expect(app.theme).toBe("mono");
    openSettings(app);
    moveDown(app, 5); // Start page
    app.handleKeys("\r"); // edit
    app.handleKeys("ex.org/start\r");
    expect(app.settings.startPage).toBe("https://ex.org/start");
    const rows = app
      .render()
      .map((row) => row.text)
      .join("\n");
    expect(rows).not.toMatch(colorSgr());
    expect(rows).toContain("Start page: https://ex.org/start");
  });
});
