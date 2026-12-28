import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { defaultConfig } from "../src/config/config.js";
import { readCache, writeCache } from "../src/fetch/cache.js";
import { decodeHtmlBytes, fetchPage, resetRateLimits } from "../src/fetch/http.js";
import { normalizeUrl, resolveLink, sanitizeUrl } from "../src/fetch/url.js";

describe("url", () => {
  it("normalizes a bare host to https", () => {
    expect(normalizeUrl("example.com/a")).toBe("https://example.com/a");
    expect(normalizeUrl("http://example.com")).toBe("http://example.com/");
  });

  it("rejects empty input", () => {
    expect(() => normalizeUrl("   ")).toThrow(/Empty URL/);
  });

  it("strips tracking params (exact and wildcard) and the hash", () => {
    const out = sanitizeUrl("https://ex.com/a?utm_source=x&utm_medium=y&fbclid=1&id=7&q=hi#frag", [
      "utm_source",
      "utm_medium",
      "fbclid",
      "utm_*",
    ]);
    expect(out).toBe("https://ex.com/a?id=7&q=hi");
  });

  it("handles wildcard patterns without touching unrelated params", () => {
    const out = sanitizeUrl("https://ex.com/?utopia=1&utm_campaign=z", ["utm_*"]);
    expect(out).toBe("https://ex.com/?utopia=1");
  });

  it("resolves relative and protocol-relative links", () => {
    expect(resolveLink("https://ex.com/dir/page", "/a")).toBe("https://ex.com/a");
    expect(resolveLink("https://ex.com/dir/page", "b?x=1")).toBe("https://ex.com/dir/b?x=1");
    expect(resolveLink("https://ex.com/", "//cdn.ex.com/x")).toBe("https://cdn.ex.com/x");
  });

  it("rejects non-http links and fragments", () => {
    expect(resolveLink("https://ex.com/", "mailto:a@b.c")).toBeNull();
    expect(resolveLink("https://ex.com/", "javascript:alert(1)")).toBeNull();
    expect(resolveLink("https://ex.com/", "#top")).toBeNull();
    expect(resolveLink("https://ex.com/", "")).toBeNull();
  });
});

describe("cache", () => {
  it("stores and reads entries within TTL", () => {
    const dir = mkdtempSync(join(tmpdir(), "scrynet-cache-"));
    const entry = {
      url: "https://ex.com/",
      status: 200,
      contentType: "text/html",
      body: "<p>hi</p>",
      fetchedAt: 1000,
    };
    writeCache(dir, entry);
    expect(readCache(dir, entry.url, 60, () => 2000)).toEqual(entry);
    expect(readCache(dir, entry.url, 0, () => 2000)).toBeNull();
  });

  it("expires entries after the TTL", () => {
    const dir = mkdtempSync(join(tmpdir(), "scrynet-cache-"));
    writeCache(dir, {
      url: "https://ex.com/",
      status: 200,
      contentType: "text/html",
      body: "x",
      fetchedAt: 0,
    });
    expect(readCache(dir, "https://ex.com/", 1, () => 1001)).toBeNull();
    expect(readCache(dir, "https://other.ex/", 60, () => 1)).toBeNull();
  });

  it("returns null for corrupt cache files", () => {
    const dir = mkdtempSync(join(tmpdir(), "scrynet-cache-"));
    const url = "https://ex.com/broken";
    const file = join(dir, "cache", `${createHash("sha256").update(url).digest("hex")}.json`);
    mkdirSync(join(dir, "cache"), { recursive: true });
    writeFileSync(file, "{not json");
    expect(readCache(dir, url, 60, () => 1)).toBeNull();
  });
});

describe("fetchPage", () => {
  beforeEach(() => {
    resetRateLimits();
  });

  function htmlResponse() {
    return new Response("<html><body><p>hello</p></body></html>", {
      status: 200,
      headers: { "content-type": "text/html; charset=utf-8" },
    });
  }

  it("fetches html, sends the transparent UA and caches the result", async () => {
    const stateHome = mkdtempSync(join(tmpdir(), "scrynet-state-"));
    const env = { XDG_STATE_HOME: stateHome };
    const calls: Array<{ url: string; ua: string | null }> = [];
    const fetchImpl = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const headers = new Headers(init?.headers);
      calls.push({ url: String(input), ua: headers.get("user-agent") });
      return new Response("<html><p>hi</p></html>", {
        status: 200,
        headers: { "content-type": "text/html" },
      });
    }) as unknown as typeof fetch;

    const config = defaultConfig();
    const first = await fetchPage("https://ex.com/a?utm_source=z", config, {
      fetchImpl,
      env,
      home: "/home/u",
      now: () => 5000,
    });
    expect(first.body).toContain("hi");
    expect(first.fromCache).toBe(false);
    expect(calls[0]?.url).toBe("https://ex.com/a");
    expect(calls[0]?.ua).toBe(`scrynet/0.1.0`);

    const second = await fetchPage("https://ex.com/a", config, {
      fetchImpl,
      env,
      home: "/home/u",
      now: () => 6000,
    });
    expect(second.fromCache).toBe(true);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it("waits for the per-host rate limit", async () => {
    const stateHome = mkdtempSync(join(tmpdir(), "scrynet-state-"));
    const slept: number[] = [];
    const fetchImpl = (async () =>
      new Response("<p>x</p>", {
        status: 200,
        headers: { "content-type": "text/html" },
      })) as unknown as typeof fetch;
    const config = defaultConfig();
    let clock = 10_000;
    const deps = {
      fetchImpl,
      env: { XDG_STATE_HOME: stateHome },
      home: "/home/u",
      now: () => clock,
      sleep: async (ms: number) => {
        slept.push(ms);
        clock += ms;
      },
    };
    await fetchPage("https://ex.com/1", config, deps);
    clock += 200;
    await fetchPage("https://ex.com/2", config, deps);
    expect(slept).toEqual([800]);
    clock += 2000;
    await fetchPage("https://ex.com/3", config, deps);
    expect(slept).toEqual([800]);
  });

  it("does not rate limit across different hosts", async () => {
    const stateHome = mkdtempSync(join(tmpdir(), "scrynet-state-"));
    const slept: number[] = [];
    const fetchImpl = (async () =>
      new Response("<p>x</p>", {
        status: 200,
        headers: { "content-type": "text/html" },
      })) as unknown as typeof fetch;
    await fetchPage("https://a.ex/", defaultConfig(), {
      fetchImpl,
      env: { XDG_STATE_HOME: stateHome },
      home: "/home/u",
      sleep: async (ms: number) => {
        slept.push(ms);
      },
    });
    await fetchPage("https://b.ex/", defaultConfig(), {
      fetchImpl,
      env: { XDG_STATE_HOME: stateHome },
      home: "/home/u",
      sleep: async (ms: number) => {
        slept.push(ms);
      },
    });
    expect(slept).toEqual([]);
  });

  it("reports HTTP errors with status", async () => {
    const fetchImpl = (async () =>
      new Response("nope", { status: 404 })) as unknown as typeof fetch;
    await expect(
      fetchPage("https://ex.com/missing", defaultConfig(), {
        fetchImpl,
        env: { XDG_STATE_HOME: mkdtempSync(join(tmpdir(), "scrynet-state-")) },
        home: "/home/u",
      }),
    ).rejects.toThrow(/HTTP 404/);
  });

  it("rejects unsupported content types", async () => {
    const fetchImpl = (async () =>
      new Response("%PDF", {
        status: 200,
        headers: { "content-type": "application/pdf" },
      })) as unknown as typeof fetch;
    await expect(
      fetchPage("https://ex.com/doc.pdf", defaultConfig(), {
        fetchImpl,
        env: { XDG_STATE_HOME: mkdtempSync(join(tmpdir(), "scrynet-state-")) },
        home: "/home/u",
      }),
    ).rejects.toThrow(/Unsupported content type/);
  });

  it("surfaces network errors with the URL", async () => {
    const fetchImpl = (async () => {
      throw new TypeError("network down");
    }) as unknown as typeof fetch;
    await expect(
      fetchPage("https://ex.com/", defaultConfig(), {
        fetchImpl,
        env: { XDG_STATE_HOME: mkdtempSync(join(tmpdir(), "scrynet-state-")) },
        home: "/home/u",
      }),
    ).rejects.toThrow(/Failed to fetch https:\/\/ex\.com\/: network down/);
  });

  it("returns plain text bodies unchanged", async () => {
    const fetchImpl = (async () =>
      new Response("just text", {
        status: 200,
        headers: { "content-type": "text/plain" },
      })) as unknown as typeof fetch;
    const page = await fetchPage("https://ex.com/raw.txt", defaultConfig(), {
      fetchImpl,
      env: { XDG_STATE_HOME: mkdtempSync(join(tmpdir(), "scrynet-state-")) },
      home: "/home/u",
    });
    expect(page.body).toBe("just text");
    expect(htmlResponse).toBeDefined();
  });
});

describe("charset decoding", () => {
  it("decodes latin-1 bytes honoring the Content-Type charset", () => {
    const bytes = new Uint8Array([
      0x63, 0x69, 0x61, 0x6f, 0x20, 0xe8, 0x20, 0x62, 0x65, 0x6c, 0x6c, 0x6f,
    ]);
    expect(decodeHtmlBytes(bytes, "text/html; charset=iso-8859-1")).toBe("ciao è bello");
  });

  it("sniffs meta charset when the header has none", () => {
    const prefix = Buffer.from('<html><head><meta charset="iso-8859-1"></head><body>', "latin1");
    const tail = new Uint8Array([0xe0, 0x2e, 0x3c, 0x2f, 0x62, 0x6f, 0x64, 0x79, 0x3e]);
    const bytes = new Uint8Array(prefix.length + tail.length);
    bytes.set(prefix, 0);
    bytes.set(tail, prefix.length);
    expect(decodeHtmlBytes(bytes, "text/html")).toContain("à.</body>");
  });

  it("decodes UTF-8 by default", () => {
    const bytes = new TextEncoder().encode("perché è così");
    expect(decodeHtmlBytes(bytes, "text/html; charset=utf-8")).toBe("perché è così");
  });
});
