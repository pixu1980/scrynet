import { mkdtempSync, readdirSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { BUILTIN_BLOCKLIST, defaultConfig } from "../src/config/config.js";
import { extractPage } from "../src/extract/readability.js";
import { readCache, writeCache } from "../src/fetch/cache.js";
import { fetchPage, MAX_BODY_BYTES, resetRateLimits } from "../src/fetch/http.js";
import { fetchImage, isPrivateHost } from "../src/fetch/image.js";
import { fetchWithMirror } from "../src/fetch/mirror.js";
import { normalizeUrl, sanitizeUrl } from "../src/fetch/url.js";
import { articleToMarkdown } from "../src/render/markdown.js";
import {
  loadBookmarks,
  loadHistory,
  loadSession,
  saveBookmarks,
  saveHistory,
  saveSession,
} from "../src/state/state.js";
import { App } from "../src/tui/app.js";

function tempEnv() {
  return { XDG_STATE_HOME: mkdtempSync(join(tmpdir(), "scrynet-sec-")) };
}

describe("URL scheme allowlist", () => {
  it("rejects non-http(s) schemes in normalizeUrl and sanitizeUrl", () => {
    for (const raw of [
      "data:text/html,<h1>x</h1>",
      "file:///etc/passwd",
      "javascript:alert(1)",
      "blob:https://ex.com/1",
      "ftp://ex.com/a",
    ]) {
      expect(() => normalizeUrl(raw)).toThrow(/Unsupported URL scheme/);
      expect(() => sanitizeUrl(raw, [])).toThrow(/Unsupported URL scheme/);
    }
    expect(normalizeUrl("https://ex.com/a")).toBe("https://ex.com/a");
    expect(normalizeUrl("ex.com/a")).toBe("https://ex.com/a");
  });
});

describe("untrusted control character stripping", () => {
  it("strips C0/C1/DEL from extracted title, text, links and images", () => {
    const html = `<html><head><title>Ti\x1b[31mtle\x07</title></head><body>
      <article><h1>Head\x1b[0ming</h1>
      <p>${"Body text with controls \x07 and \u009b31m inside. ".repeat(8)}</p>
      <p><a href="https://ex.com/a">Link\x07 text</a></p>
      <img src="https://ex.com/i.png" alt="Alt\x1b[0m text">
      </article></body></html>`;
    const page = extractPage(html, "https://ex.com/", BUILTIN_BLOCKLIST);
    const serialized = JSON.stringify(page);
    expect(serialized).not.toContain("\\u0007");
    expect(serialized).not.toContain("\\u001b");
    expect(serialized).not.toContain("\\u009b");
    expect(page.title).toContain("Head");
    expect(page.links[0]?.text).toContain("Link");
    expect(page.images[0]?.alt).toContain("Alt");
  });

  it("strips controls from markdown output", () => {
    const md = articleToMarkdown({
      title: "T\x07",
      html: "<p>Hello\x1b[31m world\x07</p>",
      text: "x",
      links: [],
      images: [],
    });
    expect(md).not.toContain("\x07");
    expect(md).not.toContain("\x1b");
  });

  it("sanitizes state files on save and load", () => {
    const env = tempEnv();
    saveHistory(
      [{ url: "https://ex.com/", title: "Bad\x1b[31m\x07", visitedAt: 1 }],
      env,
      "/home/u",
    );
    saveBookmarks([{ url: "https://ex.com/", title: "Mark\x07" }], env, "/home/u");
    saveSession(
      {
        tabs: [
          {
            url: "https://ex.com/",
            title: "Tab\x07",
            history: ["https://ex.com/\x07"],
            historyIndex: 0,
            scroll: 0,
          },
        ],
        active: 0,
      },
      env,
      "/home/u",
    );
    expect(loadHistory(env, "/home/u")[0]?.title).not.toContain("\x1b");
    expect(loadHistory(env, "/home/u")[0]?.title).not.toContain("\x07");
    expect(loadHistory(env, "/home/u")[0]?.title).toContain("Bad");
    expect(loadBookmarks(env, "/home/u")[0]?.title).not.toContain("\x07");
    expect(loadSession(env, "/home/u").tabs[0]?.title).not.toContain("\x07");
    expect(loadSession(env, "/home/u").tabs[0]?.history[0]).not.toContain("\x07");
  });

  it("sanitizes title, tab strip, bookmarks and modal rendering", async () => {
    const env = tempEnv();
    const app = new App({
      config: defaultConfig(),
      env,
      home: "/home/u",
      width: 80,
      height: 20,
      protocol: "kitty",
      loadPageImpl: async (url) => ({
        url,
        article: {
          title: "Title\x1b[31m\x07",
          html: '<p>Body\x07</p><p><img src="https://ex.com/i.png" alt="Alt\x1b[0m\x07"></p>',
          text: "Body",
          links: [{ index: 1, text: "Link\x07", url: "https://ex.com/l" }],
          images: [{ index: 1, alt: "Alt\x1b[0m\x07", url: "https://ex.com/i.png" }],
        },
        usedHeadless: false,
      }),
      fetchImageImpl: async () => new Uint8Array([1, 2, 3]),
    });
    await app.openUrl("https://ex.com/a");
    app.handleKeys("m");
    app.handleKeys("v");
    const bookmarks = app
      .render()
      .map((row) => row.text)
      .join("\n");
    app.handleKeys("\x1b");
    const rows = app
      .render()
      .map((row) => row.text)
      .join("\n");
    for (const rendered of [rows, bookmarks]) {
      expect(rendered).not.toContain("\x07");
      expect(rendered).not.toContain("\x1b[31m");
    }
    const imageRow = app.render().findIndex((row) => row.text.includes("[image: Alt"));
    app.handleKeys(`\x1b[<0;3;${imageRow + 1}M\x1b[<0;3;${imageRow + 1}m`);
    expect(app.mode).toBe("image");
    const modal = app
      .render()
      .map((row) => row.text)
      .join("\n");
    expect(modal).not.toContain("\x07");
    expect(modal).not.toContain("\x1b[31m");
  });
});

describe("state and cache permissions", () => {
  it("creates state dir 0700 and files 0600", () => {
    const env = tempEnv();
    saveHistory([{ url: "https://ex.com/", title: "T", visitedAt: 1 }], env, "/home/u");
    const dir = join(env.XDG_STATE_HOME, "scrynet");
    expect(statSync(dir).mode & 0o777).toBe(0o700);
    expect(statSync(join(dir, "history.json")).mode & 0o777).toBe(0o600);
  });

  it("creates cache dir 0700 and files 0600", () => {
    const dir = mkdtempSync(join(tmpdir(), "scrynet-cache-perm-"));
    writeCache(dir, {
      url: "https://ex.com/",
      status: 200,
      contentType: "text/html",
      body: "x",
      fetchedAt: 1,
    });
    expect(statSync(join(dir, "cache")).mode & 0o777).toBe(0o700);
    const files = readdirSync(join(dir, "cache"));
    expect(files).toHaveLength(1);
    expect(statSync(join(dir, "cache", files[0] ?? "")).mode & 0o777).toBe(0o600);
  });

  it("prunes expired cache entries on write using the TTL", () => {
    const dir = mkdtempSync(join(tmpdir(), "scrynet-cache-prune-"));
    writeCache(
      dir,
      {
        url: "https://old.ex/",
        status: 200,
        contentType: "text/html",
        body: "old",
        fetchedAt: 1000,
      },
      60,
    );
    writeCache(
      dir,
      {
        url: "https://new.ex/",
        status: 200,
        contentType: "text/html",
        body: "new",
        fetchedAt: 100000,
      },
      60,
    );
    expect(readCache(dir, "https://old.ex/", 3600, () => 100000)).toBeNull();
    expect(readCache(dir, "https://new.ex/", 3600, () => 100000)).not.toBeNull();
    expect(readdirSync(join(dir, "cache"))).toHaveLength(1);
  });
});

it("writes exported markdown files with 0600 permissions", async () => {
  const workdir = mkdtempSync(join(tmpdir(), "scrynet-export-perm-"));
  const previous = process.cwd();
  const app = new App({
    config: defaultConfig(),
    env: tempEnv(),
    home: "/home/u",
    width: 80,
    height: 20,
    protocol: "none",
    loadPageImpl: async (url) => ({
      url,
      article: {
        title: "Export Test",
        html: "<p>Body</p>",
        text: "Body",
        links: [],
        images: [],
      },
      usedHeadless: false,
    }),
  });
  try {
    process.chdir(workdir);
    await app.openUrl("https://ex.com/a");
    app.handleKeys("E");
    await app.settle();
    const exported = join(workdir, "export-test.md");
    expect(statSync(exported).mode & 0o777).toBe(0o600);
  } finally {
    process.chdir(previous);
  }
});

describe("response size caps", () => {
  it("rejects HTML responses over 10 MiB by header and actual size", async () => {
    resetRateLimits();
    const headerFetch = (async () =>
      new Response("x", {
        status: 200,
        headers: { "content-type": "text/html", "content-length": String(MAX_BODY_BYTES + 1) },
      })) as unknown as typeof fetch;
    await expect(
      fetchPage("https://ex.com/big", defaultConfig(), {
        fetchImpl: headerFetch,
        env: tempEnv(),
        home: "/home/u",
      }),
    ).rejects.toThrow(/Response too large/);

    const big = new Uint8Array(MAX_BODY_BYTES + 1);
    const bodyFetch = (async () =>
      new Response(big, {
        status: 200,
        headers: { "content-type": "text/html" },
      })) as unknown as typeof fetch;
    await expect(
      fetchPage("https://ex.com/big2", defaultConfig(), {
        fetchImpl: bodyFetch,
        env: tempEnv(),
        home: "/home/u",
      }),
    ).rejects.toThrow(/Response too large/);
  });

  it("rejects mirror responses over 10 MiB by header and actual size", async () => {
    const headerFetch = (async () =>
      new Response("x", {
        status: 200,
        headers: { "content-type": "text/html", "content-length": String(MAX_BODY_BYTES + 1) },
      })) as unknown as typeof fetch;
    await expect(
      fetchWithMirror("https://ex.com/a", defaultConfig(), { fetchImpl: headerFetch }),
    ).rejects.toThrow(/too large/);
    const big = new Uint8Array(MAX_BODY_BYTES + 1);
    const bodyFetch = (async () =>
      new Response(big, {
        status: 200,
        headers: { "content-type": "text/html" },
      })) as unknown as typeof fetch;
    await expect(
      fetchWithMirror("https://ex.com/a", defaultConfig(), { fetchImpl: bodyFetch }),
    ).rejects.toThrow(/too large/);
  });
});

describe("image private host blocking", () => {
  it("classifies loopback, private and link-local literal hosts", () => {
    for (const host of [
      "localhost",
      "foo.localhost",
      "0.0.0.0",
      "127.0.0.1",
      "127.255.255.254",
      "10.1.2.3",
      "172.16.0.1",
      "172.31.255.255",
      "192.168.1.1",
      "169.254.1.1",
      "[::1]",
      "[fc00::1]",
      "[fd12::1]",
      "[fe80::1]",
    ]) {
      expect(isPrivateHost(host), host).toBe(true);
    }
    for (const host of ["8.8.8.8", "172.32.0.1", "example.com", "[2001:4860:4860::8888]"]) {
      expect(isPrivateHost(host), host).toBe(false);
    }
  });

  it("refuses to fetch images from private hosts before any request", async () => {
    const fetchImpl = vi.fn(
      async () => new Response(new Uint8Array([1]), { status: 200 }),
    ) as unknown as typeof fetch;
    for (const url of [
      "http://localhost/i.png",
      "http://127.0.0.1/i.png",
      "http://10.0.0.1/i.png",
      "http://172.16.0.1/i.png",
      "http://192.168.0.1/i.png",
      "http://169.254.0.1/i.png",
      "http://[::1]/i.png",
      "http://[fc00::1]/i.png",
      "http://[fe80::1]/i.png",
    ]) {
      await expect(fetchImage(url, defaultConfig(), { fetchImpl })).rejects.toThrow(/private host/);
    }
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});
