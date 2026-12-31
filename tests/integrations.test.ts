import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { completionScript, manPageText } from "../src/cli/completions.js";
import { defaultConfig, parseConfig } from "../src/config/config.js";
import { discoverFeedLinks, isFeedDocument, parseFeedDocument } from "../src/extract/feed.js";
import { runExtractorPlugin } from "../src/extract/plugin.js";
import type { ExtractedPage } from "../src/extract/readability.js";
import { loadPage } from "../src/fetch/pipeline.js";
import { runCli } from "../src/index.js";
import { articleToMarkdown } from "../src/render/markdown.js";
import { loadBookmarks } from "../src/state/state.js";
import { App } from "../src/tui/app.js";
import { openTextExternal } from "../src/tui/editor.js";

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

const RSS = `<?xml version="1.0"?>
<rss version="2.0"><channel>
  <title>Example Feed</title>
  <link>https://ex.com/</link>
  <item>
    <title>First Post</title>
    <link>https://ex.com/posts/1</link>
    <pubDate>Tue, 01 Jan 2026</pubDate>
    <description><![CDATA[<p>First post body with <a href="https://ex.com/ref">a reference</a>.</p>]]></description>
  </item>
  <item>
    <title>Second Post</title>
    <link>https://ex.com/posts/2</link>
    <description>Second post body.</description>
  </item>
</channel></rss>`;

const ATOM = `<?xml version="1.0"?>
<feed xmlns="http://www.w3.org/2005/Atom">
  <title>Atom Feed</title>
  <entry>
    <title>Atom Entry</title>
    <link href="https://ex.com/atom/1" rel="alternate"/>
    <updated>2026-01-02T00:00:00Z</updated>
    <summary>Atom entry summary.</summary>
  </entry>
</feed>`;

describe("RSS/Atom feed reader", () => {
  it("discovers feed links in HTML and detects/parses RSS and Atom documents", () => {
    const html = `<html><head>
      <link rel="alternate" type="application/rss+xml" title="Blog RSS" href="/feed.xml">
      <link rel="alternate" type="application/atom+xml" href="https://ex.com/atom.xml">
    </head><body></body></html>`;
    const links = discoverFeedLinks(html, "https://ex.com/page");
    expect(links).toEqual([
      { title: "Blog RSS", url: "https://ex.com/feed.xml", type: "application/rss+xml" },
      {
        title: "https://ex.com/atom.xml",
        url: "https://ex.com/atom.xml",
        type: "application/atom+xml",
      },
    ]);
    expect(isFeedDocument(RSS, "application/rss+xml")).toBe(true);
    expect(isFeedDocument("<html></html>", "text/html")).toBe(false);
    const rss = parseFeedDocument(RSS, "https://ex.com/feed.xml");
    expect(rss.title).toBe("Example Feed");
    expect(rss.text).toContain("First Post");
    expect(rss.text).toContain("Second post body");
    expect(rss.links.some((link) => link.url === "https://ex.com/posts/1")).toBe(true);
    expect(rss.links.some((link) => link.url === "https://ex.com/ref")).toBe(true);
    const md = articleToMarkdown(rss);
    expect(md).toContain("## First Post");
    expect(md).toContain("Second Post");
    const atom = parseFeedDocument(ATOM, "https://ex.com/atom.xml");
    expect(atom.title).toBe("Atom Feed");
    expect(atom.text).toContain("Atom entry summary.");
    expect(atom.links.some((link) => link.url === "https://ex.com/atom/1")).toBe(true);
  });

  it("loads a feed URL through the pipeline as a readable document and exposes discovered feeds", async () => {
    const fetchImpl = vi.fn(
      async () =>
        new Response(RSS, { status: 200, headers: { "content-type": "application/rss+xml" } }),
    ) as unknown as typeof fetch;
    const env = { XDG_STATE_HOME: mkdtempSync(join(tmpdir(), "scrynet-feed-")) };
    const page = await loadPage("https://ex.com/feed.xml", defaultConfig(), {
      fetchImpl,
      env,
      home: "/home/u",
    });
    expect(page.article.title).toBe("Example Feed");
    expect(articleToMarkdown(page.article)).toContain("## First Post");
    const htmlFetch = vi.fn(
      async () =>
        new Response(
          '<html><head><link rel="alternate" type="application/rss+xml" title="Blog" href="/feed.xml"></head><body><article><h1>Site</h1><p>' +
            "Long article body words ".repeat(20) +
            "</p></article></body></html>",
          { status: 200, headers: { "content-type": "text/html" } },
        ),
    ) as unknown as typeof fetch;
    const home = await loadPage("https://ex.com/", defaultConfig(), {
      fetchImpl: htmlFetch,
      env,
      home: "/home/u",
    });
    expect(home.feeds?.some((feed) => feed.url === "https://ex.com/feed.xml")).toBe(true);
  });
});

describe("CLI integrations", () => {
  const articlePage = () =>
    article({
      title: "Dump Page",
      html: '<p>dump text <a href="https://ex.com/l">link</a></p><img src="https://ex.com/i.png" alt="pic">',
      text: "dump text link",
      links: [{ index: 1, text: "link", url: "https://ex.com/l" }],
      images: [{ index: 1, alt: "pic", url: "https://ex.com/i.png" }],
    });

  it("dumps structured JSON with --dump --json", async () => {
    const out: string[] = [];
    const code = await runCli(["--dump", "https://ex.com/a", "--json"], {
      env: { XDG_STATE_HOME: mkdtempSync(join(tmpdir(), "scrynet-dump-")) },
      home: "/home/u",
      write: (text) => out.push(text),
      writeError: () => {},
      loadPageImpl: async (url) => ({
        url,
        article: articlePage(),
        usedHeadless: false,
        source: "http",
      }),
    });
    expect(code).toBe(0);
    const parsed = JSON.parse(out.join("")) as Record<string, unknown>;
    expect(parsed).toMatchObject({
      url: "https://ex.com/a",
      title: "Dump Page",
      source: "http",
    });
    expect(String(parsed.markdown)).toContain("# Dump Page");
    expect(String(parsed.text)).toContain("dump text");
    expect(Array.isArray(parsed.links)).toBe(true);
    expect(Array.isArray(parsed.images)).toBe(true);
  });

  it("exports HTML format and imports/exports bookmarks via CLI", async () => {
    const env = { XDG_STATE_HOME: mkdtempSync(join(tmpdir(), "scrynet-cli-bookmarks-")) };
    const out: string[] = [];
    const htmlCode = await runCli(["--export", "https://ex.com/a", "--format", "html"], {
      env,
      home: "/home/u",
      write: (text) => out.push(text),
      writeError: () => {},
      loadPageImpl: async (url) => ({ url, article: articlePage(), usedHeadless: false }),
    });
    expect(htmlCode).toBe(0);
    expect(out.join("")).toContain("<h1>Dump Page</h1>");
    out.length = 0;
    const jsonFile = join(env.XDG_STATE_HOME, "in.json");
    writeFileSync(
      jsonFile,
      JSON.stringify({ bookmarks: [{ url: "https://ex.com/b", title: "B", folder: "News" }] }),
    );
    const importCode = await runCli(["--import-bookmarks", jsonFile], {
      env,
      home: "/home/u",
      write: (text) => out.push(text),
      writeError: () => {},
    });
    expect(importCode).toBe(0);
    expect(out.join("")).toContain("Imported 1 bookmarks");
    expect(loadBookmarks(env, "/home/u")).toEqual([
      { url: "https://ex.com/b", title: "B", folder: "News" },
    ]);
    out.length = 0;
    const exportCode = await runCli(["--export-bookmarks", "html"], {
      env,
      home: "/home/u",
      write: (text) => out.push(text),
      writeError: () => {},
    });
    expect(exportCode).toBe(0);
    expect(out.join("")).toContain("NETSCAPE-Bookmark-file-1");
    const htmlFile = join(env.XDG_STATE_HOME, "in.html");
    writeFileSync(
      htmlFile,
      '<!DOCTYPE NETSCAPE-Bookmark-file-1><DL><p><DT><H3>Reading</H3><DL><p><DT><A HREF="https://ex.com/c">C</A></DL><p></DL><p>',
    );
    await runCli(["--import-bookmarks", htmlFile], {
      env,
      home: "/home/u",
      write: () => {},
      writeError: () => {},
    });
    expect(
      loadBookmarks(env, "/home/u").some(
        (bookmark) => bookmark.url === "https://ex.com/c" && bookmark.folder === "Reading",
      ),
    ).toBe(true);
  });

  it("prints completions and man page and ships completion/man files", async () => {
    const out: string[] = [];
    for (const shell of ["bash", "zsh", "fish"]) {
      out.length = 0;
      const code = await runCli(["--completions", shell], {
        write: (text) => out.push(text),
        writeError: () => {},
      });
      expect(code).toBe(0);
      expect(out.join("")).toContain("scrynet");
      expect(completionScript(shell as "bash" | "zsh" | "fish")).toContain("scrynet");
    }
    out.length = 0;
    const manCode = await runCli(["--man"], {
      write: (text) => out.push(text),
      writeError: () => {},
    });
    expect(manCode).toBe(0);
    expect(out.join("")).toContain("SCRYNET(1)");
    expect(manPageText()).toContain("--dump");
    for (const file of [
      "completions/scrynet.bash",
      "completions/scrynet.zsh",
      "completions/scrynet.fish",
      "man/scrynet.1",
    ]) {
      expect(existsSync(file)).toBe(true);
      expect(readFileSync(file, "utf8").length).toBeGreaterThan(20);
    }
  });
});

describe("external editor/pager and extractor plugin", () => {
  it("opens markdown in an external editor or pager with injectable runner", async () => {
    const calls: Array<{ command: string; args: readonly string[]; input?: string }> = [];
    let fileContent = "";
    const command = await openTextExternal("hello markdown", "Title", "editor", {
      env: { VISUAL: "my-editor" },
      runner: (cmd, args, input) => {
        calls.push({ command: cmd, args, ...(input === undefined ? {} : { input }) });
        if (args[0] !== undefined) {
          fileContent = readFileSync(args[0], "utf8");
        }
      },
    });
    expect(command).toBe("my-editor");
    expect(calls[0]?.command).toBe("my-editor");
    expect(calls[0]?.args[0]).toContain("title.md");
    expect(fileContent).toBe("hello markdown");
    await openTextExternal("pager text", "Title", "pager", {
      env: { PAGER: "my-pager" },
      runner: (cmd, args, input) => {
        calls.push({ command: cmd, args, ...(input === undefined ? {} : { input }) });
      },
    });
    expect(calls.at(-1)?.command).toBe("my-pager");
    expect(calls.at(-1)?.input).toBe("pager text");
  });

  it("runs configured extractor module and command hooks through loadPage", async () => {
    expect(() => parseConfig({ extractor: {} })).toThrow(/extractor/);
    expect(() => parseConfig({ extractor: { module: "a", command: "b" } })).toThrow(/extractor/);
    const dir = mkdtempSync(join(tmpdir(), "scrynet-plugin-"));
    const moduleFile = join(dir, "extractor.mjs");
    writeFileSync(
      moduleFile,
      `export default function (input) { return { title: "Plugin " + input.mode, html: "<p>plugin body for " + input.url + "</p>", text: "plugin body", links: [], images: [] }; }\n`,
    );
    const fetchImpl = vi.fn(
      async () => new Response("<html><body><p>raw</p></body></html>", { status: 200 }),
    ) as unknown as typeof fetch;
    const env = { XDG_STATE_HOME: mkdtempSync(join(tmpdir(), "scrynet-plugin-state-")) };
    const moduleConfig = {
      ...parseConfig({ extractor: { module: moduleFile } }),
      headless: { enabled: false, thresholdChars: 300 },
    };
    const modulePage = await loadPage("https://ex.com/a", moduleConfig, {
      fetchImpl,
      env,
      home: "/home/u",
    });
    expect(modulePage.article.title).toBe("Plugin reader");
    expect(articleToMarkdown(modulePage.article)).toContain("plugin body");

    const commandScript = join(dir, "extractor.mjs");
    writeFileSync(
      commandScript,
      `let data=""; process.stdin.on("data", c => data += c); process.stdin.on("end", () => { const input = JSON.parse(data); process.stdout.write(JSON.stringify({ title: "Command " + input.mode, html: "<p>command body</p>", text: "command body", links: [], images: [] })); });\n`,
    );
    const commandConfig = {
      ...parseConfig({ extractor: { command: process.execPath, args: [commandScript] } }),
      headless: { enabled: false, thresholdChars: 300 },
    };
    const commandPage = await loadPage("https://ex.com/a", commandConfig, {
      fetchImpl,
      env,
      home: "/home/u",
    });
    expect(commandPage.article.title).toBe("Command reader");
    expect(articleToMarkdown(commandPage.article)).toContain("command body");
    const direct = await runExtractorPlugin(
      { module: moduleFile },
      { html: "<p>x</p>", url: "https://ex.com/x", selectors: [], mode: "full" },
    );
    expect(direct.title).toBe("Plugin full");
  });

  it("wires editor action and feed entries into the App palette", async () => {
    const env = {
      XDG_STATE_HOME: mkdtempSync(join(tmpdir(), "scrynet-integration-app-")),
      VISUAL: "editor-x",
    };
    const runner = vi.fn();
    const loaded: string[] = [];
    const app = new App({
      config: defaultConfig(),
      env,
      home: "/home/u",
      width: 100,
      height: 24,
      protocol: "none",
      externalRunner: runner,
      loadPageImpl: async (url) => {
        loaded.push(url);
        return {
          url,
          article: article({ title: "Feed Page" }),
          usedHeadless: false,
          feeds: [{ title: "Blog", url: "https://ex.com/feed.xml", type: "application/rss+xml" }],
        };
      },
    });
    await app.openUrl("https://ex.com/a");
    app.handleKeys("e");
    await Promise.resolve();
    expect(runner).toHaveBeenCalledWith("editor-x", expect.any(Array));
    app.handleKeys("\x0bblog\r");
    await app.settle();
    expect(loaded).toContain("https://ex.com/feed.xml");
  });
});
