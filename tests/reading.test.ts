import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { BUILTIN_BLOCKLIST, defaultConfig, parseConfig } from "../src/config/config.js";
import { buildEpub, markdownToHtml, renderHtmlDocument } from "../src/export/formats.js";
import type { ExtractedPage } from "../src/extract/readability.js";
import { extractPage } from "../src/extract/readability.js";
import { wrapText } from "../src/render/document.js";
import { alignPipeTable, visibleMarkdownWidth } from "../src/render/table.js";
import { stringWidth } from "../src/render/width.js";
import { defaultSettings, loadReadLater, loadSettings, saveSettings } from "../src/state/state.js";
import { App } from "../src/tui/app.js";
import { ansiTruncate, truncate } from "../src/tui/text.js";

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
      config: ReturnType<typeof defaultConfig>,
    ) => Promise<{ url: string; article: ExtractedPage; usedHeadless: boolean }>;
    writeExport?: (markdown: string, title: string, format?: string, url?: string) => string;
  } = {},
) {
  const env = overrides.env ?? { XDG_STATE_HOME: mkdtempSync(join(tmpdir(), "scrynet-reading-")) };
  const clipboard = vi.fn();
  const writeExport =
    overrides.writeExport ??
    vi.fn((_md: string, title: string, format?: string) => `/tmp/${title}.${format ?? "md"}`);
  const app = new App({
    config: overrides.config ?? defaultConfig(),
    env,
    home: "/home/u",
    width: 120,
    height: 24,
    protocol: "none",
    now: () => 1000,
    clipboard,
    writeExport,
    loadPageImpl:
      overrides.loadPageImpl ??
      (async (url) => ({ url, article: article({ title: `T ${url}` }), usedHeadless: false })),
  });
  return { app, env, clipboard, writeExport };
}

describe("reader and full-page extraction mode", () => {
  const html = `<!doctype html><html><head><title>Mode Page</title></head><body>
    <main>
      <article>
        <h1>Mode Page</h1>
        <p>${"Readable article prose with enough words for Readability to keep this body. ".repeat(10)}</p>
      </article>
      <section><h2>Extra full-page section</h2><p>Full page extra paragraph that reader mode may drop.</p></section>
    </main>
  </body></html>`;

  it("extracts reader content by default and pruned main content in full mode", () => {
    const reader = extractPage(html, "https://ex.com/mode", BUILTIN_BLOCKLIST, "reader");
    const full = extractPage(html, "https://ex.com/mode", BUILTIN_BLOCKLIST, "full");
    expect(reader.text).toContain("Readable article prose");
    expect(full.text).toContain("Extra full-page section");
    expect(full.text).toContain("Full page extra paragraph");
  });

  it("persists readerMode setting and passes it through effective config", () => {
    const base = parseConfig({ readerMode: "full" });
    expect(base.readerMode).toBe("full");
    const env = { XDG_STATE_HOME: mkdtempSync(join(tmpdir(), "scrynet-reader-")) };
    saveSettings({ ...defaultSettings(), readerMode: "full" }, env, "/home/u");
    expect(loadSettings(env, "/home/u").readerMode).toBe("full");
  });

  it("toggles reader/full in the app and reloads with the mode", async () => {
    const modes: string[] = [];
    const { app } = makeApp({
      loadPageImpl: async (url, config) => {
        modes.push(config.readerMode);
        return { url, article: article({ title: config.readerMode }), usedHeadless: false };
      },
    });
    await app.openUrl("https://ex.com/a");
    expect(modes).toEqual(["reader"]);
    app.handleKeys("R");
    await app.settle();
    expect(app.settings.readerMode).toBe("full");
    expect(modes).toEqual(["reader", "full"]);
    expect(app.activeTab.title).toBe("full");
  });
});

describe("read later offline", () => {
  it("saves a page, lists it, opens offline without network and removes it", async () => {
    const env = { XDG_STATE_HOME: mkdtempSync(join(tmpdir(), "scrynet-later-")) };
    const loads: string[] = [];
    const { app } = makeApp({
      env,
      loadPageImpl: async (url) => {
        loads.push(url);
        return {
          url,
          article: article({
            title: "Saved Page",
            html: '<p>offline words</p><p><a href="https://ex.com/next">next</a></p>',
            links: [{ index: 1, text: "next", url: "https://ex.com/next" }],
          }),
          usedHeadless: false,
        };
      },
    });
    await app.openUrl("https://ex.com/save");
    app.handleKeys("L");
    expect(app.status).toContain("Saved for later");
    const stored = loadReadLater(env, "/home/u");
    expect(stored).toHaveLength(1);
    expect(stored[0]?.markdown).toContain("offline words");
    expect(stored[0]?.links[0]?.url).toBe("https://ex.com/next");
    app.handleKeys("\x0bread later list\r");
    expect(app.mode).toBe("readlater");
    expect(app.render().some((row) => row.text.includes("Saved Page"))).toBe(true);
    app.handleKeys("\r");
    expect(app.mode).toBe("normal");
    expect(loads).toEqual(["https://ex.com/save"]);
    expect(app.activeTab.title).toBe("Saved Page");
    expect(app.activeTab.markdown).toContain("offline words");
    expect(app.status).toContain("Offline");
    app.handleKeys("\x0bread later list\r");
    app.handleKeys("d");
    expect(loadReadLater(env, "/home/u")).toEqual([]);
  });
});

describe("export formats", () => {
  it("renders HTML from markdown with headings, links and lists", () => {
    const html = renderHtmlDocument(
      "Export Title",
      "# Export Title\n\nHello [next][1]\n\n- one\n- two\n\n[1] https://ex.com/next",
    );
    expect(html).toContain("<h1>Export Title</h1>");
    expect(html).toContain('<a href="https://ex.com/next">next</a>');
    expect(html).toContain("<li>one</li>");
    expect(markdownToHtml("# H\n\nText")).toContain("<h1>H</h1>");
  });

  it("builds a minimal valid EPUB zip with mimetype, container, OPF and XHTML", () => {
    const epub = buildEpub("# Title\n\nBody text", "Title", "https://ex.com/page");
    expect(epub.subarray(0, 4).toString("latin1")).toBe("PK\u0003\u0004");
    const text = epub.toString("latin1");
    for (const name of [
      "mimetype",
      "META-INF/container.xml",
      "OEBPS/content.opf",
      "OEBPS/content.xhtml",
    ]) {
      expect(text).toContain(name);
    }
    expect(text).toContain("application/epub+zip");
    expect(text).toContain("OEBPS/content.opf");
    expect(text).toContain("application/xhtml+xml");
    expect(text.indexOf("mimetype")).toBeLessThan(text.indexOf("META-INF/container.xml"));
    const mimetypeOffset = text.indexOf("mimetype") + "mimetype".length;
    expect(text.slice(mimetypeOffset, mimetypeOffset + 20)).toBe("application/epub+zip");
  });

  it("exports the current page through App in md/html/epub formats", async () => {
    const calls: Array<{ format?: string | undefined; url?: string | undefined }> = [];
    const { app } = makeApp({
      writeExport: (_markdown, title, format, url) => {
        calls.push({ format, url });
        return `/tmp/${title}.${format ?? "md"}`;
      },
    });
    await app.openUrl("https://ex.com/a");
    expect(app.exportPage("html")).toBe("/tmp/T https://ex.com/a.html");
    app.handleKeys("\x0bexport epub\r");
    expect(calls.map((call) => call.format)).toEqual(["html", "epub"]);
    expect(calls[1]?.url).toBe("https://ex.com/a");
  });
});

describe("display width helper", () => {
  it("computes CJK, emoji and combining widths and uses them in truncation/wrapping/tables", () => {
    expect(stringWidth("abc")).toBe(3);
    expect(stringWidth("你好")).toBe(4);
    expect(stringWidth("😀")).toBe(2);
    expect(stringWidth("e\u0301")).toBe(1);
    expect(truncate("你好世界", 4)).toBe("你好");
    expect(ansiTruncate("\x1b[1m你好世界\x1b[22m", 4)).toContain("你好");
    expect(ansiTruncate("\x1b[1m你好世界\x1b[22m", 4)).not.toContain("世");
    const wrapped = wrapText("你好世界测试", 4);
    expect(wrapped).toEqual(["你好", "世界", "测试"]);
    expect(visibleMarkdownWidth("你好 **x**")).toBe(6);
    const aligned = alignPipeTable([
      ["你好", "a"],
      ["x", "世界"],
    ]);
    expect(aligned[0]).toBe("| 你好 | a    |");
    expect(aligned[1]).toBe("| x    | 世界 |");
  });
});

describe("code and table block focus/copy", () => {
  it("cycles code/table blocks, highlights focus and copies the block", async () => {
    const { app, clipboard } = makeApp({
      loadPageImpl: async (url) => ({
        url,
        article: article({
          title: "Blocks",
          html: "<p>intro</p><pre><code>const x = 1;\nconst y = 2;</code></pre><table><thead><tr><th>A</th><th>B</th></tr></thead><tbody><tr><td>1</td><td>2</td></tr></tbody></table>",
          text: "intro const x = 1; A B 1 2",
        }),
        usedHeadless: false,
      }),
    });
    await app.openUrl("https://ex.com/blocks");
    expect(app.focusedBlock).toBeNull();
    app.handleKeys("C");
    expect(app.focusedBlock).toBe("code");
    expect(app.render().some((row) => row.text.includes("\x1b[7m"))).toBe(true);
    app.handleKeys("c");
    expect(clipboard).toHaveBeenCalledWith("const x = 1;\nconst y = 2;");
    expect(app.status).toContain("Copied code block");
    app.handleKeys("C");
    expect(app.focusedBlock).toBe("table");
    app.handleKeys("c");
    expect(String(clipboard.mock.calls.at(-1)?.[0])).toContain("| A");
    expect(app.status).toContain("Copied table block");
  });
});
