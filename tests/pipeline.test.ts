import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { defaultConfig } from "../src/config/config.js";
import type { ExtractedPage } from "../src/extract/readability.js";
import {
  type BrowserLike,
  fetchWithHeadless,
  shouldBlockRequest,
  trackerHosts,
} from "../src/fetch/headless.js";
import { resetRateLimits } from "../src/fetch/http.js";
import { fetchImage } from "../src/fetch/image.js";
import { isBlockedPage, loadPage } from "../src/fetch/pipeline.js";

function _page(text: string): ExtractedPage {
  return { title: "T", html: "<p>x</p>", text, links: [], images: [] };
}

function htmlFetch(body: string, contentType = "text/html") {
  return vi.fn(async () => {
    return new Response(body, { status: 200, headers: { "content-type": contentType } });
  }) as unknown as typeof fetch;
}

const CF_BLOCK = `<!DOCTYPE html><html><head><title>Attention Required! | Cloudflare</title></head><body><h1>Sorry, you have been blocked</h1><p>You are unable to access medium.com</p></body></html>`;

function tempEnv() {
  return { XDG_STATE_HOME: mkdtempSync(join(tmpdir(), "scrynet-pipe-")) };
}

describe("loadPage pipeline", () => {
  beforeEach(() => {
    resetRateLimits();
  });

  it("skips the headless fallback when extraction clears the threshold", async () => {
    const fetchHeadless = vi.fn(async () => "<p>unused</p>");
    const result = await loadPage("https://ex.com/a", defaultConfig(), {
      fetchImpl: htmlFetch(`<html><body><p>${"word ".repeat(100)}</p></body></html>`),
      env: tempEnv(),
      home: "/home/u",
      fetchHeadless,
    });
    expect(result.usedHeadless).toBe(false);
    expect(fetchHeadless).not.toHaveBeenCalled();
    expect(result.article.text).toContain("word");
  });

  it("falls back to headless under the threshold and adopts richer content", async () => {
    const fetchHeadless = vi.fn(
      async () => `<html><body><p>${"rendered ".repeat(80)}</p></body></html>`,
    );
    const result = await loadPage("https://ex.com/spa", defaultConfig(), {
      fetchImpl: htmlFetch("<html><body><div id='app'></div></body></html>"),
      env: tempEnv(),
      home: "/home/u",
      fetchHeadless,
    });
    expect(fetchHeadless).toHaveBeenCalledWith("https://ex.com/spa", expect.anything());
    expect(result.usedHeadless).toBe(true);
    expect(result.article.text).toContain("rendered");
  });

  it("does not call headless when the kill switch is off", async () => {
    const fetchHeadless = vi.fn(async () => "<p>never</p>");
    const config = defaultConfig();
    const disabled = { ...config, headless: { ...config.headless, enabled: false } };
    const result = await loadPage("https://ex.com/spa", disabled, {
      fetchImpl: htmlFetch("<html><body><div id='app'></div></body></html>"),
      env: tempEnv(),
      home: "/home/u",
      fetchHeadless,
    });
    expect(fetchHeadless).not.toHaveBeenCalled();
    expect(result.usedHeadless).toBe(false);
  });

  it("keeps the HTTP result with a warning when headless fails", async () => {
    const fetchHeadless = vi.fn(async () => {
      throw new Error("no chrome");
    });
    const result = await loadPage("https://ex.com/spa", defaultConfig(), {
      fetchImpl: htmlFetch("<html><body><p>tiny bit</p></body></html>"),
      env: tempEnv(),
      home: "/home/u",
      fetchHeadless,
    });
    expect(result.usedHeadless).toBe(false);
    expect(result.warning).toContain("no chrome");
  });

  it("throws when headless is needed, fails, and the HTTP page is empty", async () => {
    const fetchHeadless = vi.fn(async () => {
      throw new Error("no chrome");
    });
    await expect(
      loadPage("https://ex.com/empty", defaultConfig(), {
        fetchImpl: htmlFetch("<html><body></body></html>"),
        env: tempEnv(),
        home: "/home/u",
        fetchHeadless,
      }),
    ).rejects.toThrow(/no chrome/);
  });

  it("sanitizes tracking params before fetching", async () => {
    const fetchImpl = htmlFetch(`<html><body><p>${"word ".repeat(120)}</p></body></html>`);
    await loadPage("https://ex.com/a?utm_source=x&id=2", defaultConfig(), {
      fetchImpl,
      env: tempEnv(),
      home: "/home/u",
      fetchHeadless: async () => "",
    });
    const call = (fetchImpl as unknown as { mock: { calls: Array<[string]> } }).mock.calls[0];
    expect(call?.[0]).toBe("https://ex.com/a?id=2");
  });
});

function fakeBrowser(html: string) {
  let routeHandler: ((route: unknown) => void) | undefined;
  const page = {
    route: vi.fn(async (_pattern: string, handler: (route: unknown) => void) => {
      routeHandler = handler;
    }),
    goto: vi.fn(async () => ({})),
    waitForLoadState: vi.fn(async () => ({})),
    content: vi.fn(async () => html),
  };
  const browser = {
    newPage: vi.fn(async () => page),
    close: vi.fn(async () => {}),
  };
  return { browser, page, routeHandler: () => routeHandler };
}

describe("headless fallback", () => {
  it("blocks heavy resources and tracker hosts but allows documents and scripts", () => {
    expect(shouldBlockRequest("https://ex.com/img.png", "image")).toBe(true);
    expect(shouldBlockRequest("https://ex.com/f.woff2", "font")).toBe(true);
    expect(shouldBlockRequest("https://ex.com/s.css", "stylesheet")).toBe(true);
    expect(shouldBlockRequest("https://ex.com/v.mp4", "media")).toBe(true);
    expect(shouldBlockRequest("https://ex.com/page", "document")).toBe(false);
    expect(shouldBlockRequest("https://ex.com/app.js", "script")).toBe(false);
    expect(shouldBlockRequest("https://ex.com/api", "xhr")).toBe(false);
    expect(shouldBlockRequest("https://doubleclick.net/script.js", "script")).toBe(true);
    expect(trackerHosts.length).toBeGreaterThan(0);
  });

  it("renders with a fake browser, installs request blocking, and closes", async () => {
    const fake = fakeBrowser(`<html><body><p>${"rendered ".repeat(50)}</p></body></html>`);
    const html = await fetchWithHeadless("https://ex.com/spa", defaultConfig(), {
      launch: async () => fake.browser as unknown as BrowserLike,
    });
    expect(html).toContain("rendered");
    expect(fake.browser.newPage).toHaveBeenCalledWith({ userAgent: "scrynet/0.1.0" });
    expect(fake.page.goto).toHaveBeenCalledWith(
      "https://ex.com/spa",
      expect.objectContaining({ waitUntil: "domcontentloaded" }),
    );
    expect(fake.browser.close).toHaveBeenCalled();
    const handler = fake.routeHandler();
    expect(handler).toBeTypeOf("function");
    const aborted = vi.fn(async () => {});
    const continued = vi.fn(async () => {});
    handler?.({
      request: () => ({ url: () => "https://ex.com/pic.png", resourceType: () => "image" }),
      abort: aborted,
      continue: continued,
    });
    expect(aborted).toHaveBeenCalled();
    expect(continued).not.toHaveBeenCalled();
  });

  it("wraps launch failures with an actionable message", async () => {
    await expect(
      fetchWithHeadless("https://ex.com/", defaultConfig(), {
        launch: async () => {
          throw new Error("chrome not found");
        },
      }),
    ).rejects.toThrow(/Install Google Chrome|chrome not found/);
  });
});

describe("fetchImage", () => {
  it("returns image bytes for image content types", async () => {
    const fetchImpl = vi.fn(async () => {
      return new Response(new Uint8Array([1, 2, 3]), {
        status: 200,
        headers: { "content-type": "image/png" },
      });
    }) as unknown as typeof fetch;
    const bytes = await fetchImage("https://ex.com/i.png", defaultConfig(), { fetchImpl });
    expect(Array.from(bytes)).toEqual([1, 2, 3]);
  });

  it("rejects non-image responses with a readable message", async () => {
    const fetchImpl = vi.fn(async () => {
      return new Response("<html></html>", {
        status: 200,
        headers: { "content-type": "text/html" },
      });
    }) as unknown as typeof fetch;
    await expect(
      fetchImage("https://ex.com/i.png", defaultConfig(), { fetchImpl }),
    ).rejects.toThrow(/Not an image/);
  });

  it("rejects oversized images", async () => {
    const fetchImpl = vi.fn(async () => {
      return new Response(new Uint8Array(64), {
        status: 200,
        headers: { "content-type": "image/png" },
      });
    }) as unknown as typeof fetch;
    await expect(
      fetchImage("https://ex.com/big.png", defaultConfig(), { fetchImpl, maxBytes: 16 }),
    ).rejects.toThrow(/too large/);
  });

  it("reports HTTP errors", async () => {
    const fetchImpl = vi.fn(
      async () => new Response("no", { status: 500 }),
    ) as unknown as typeof fetch;
    await expect(
      fetchImage("https://ex.com/i.png", defaultConfig(), { fetchImpl }),
    ).rejects.toThrow(/HTTP 500/);
  });
});

function mirrorConfig() {
  const config = defaultConfig();
  return { ...config, mirror: { ...config.mirror, enabled: true } };
}

describe("blocked pages and reader mirror", () => {
  beforeEach(() => {
    resetRateLimits();
  });

  it("detects Cloudflare block pages", () => {
    expect(isBlockedPage(CF_BLOCK)).toBe(true);
    expect(isBlockedPage("<html><head><title>Just a moment...</title></head></html>")).toBe(true);
    expect(isBlockedPage("<html><body><p>Normal article about Cloudflare</p></body></html>")).toBe(
      false,
    );
  });

  it("tries headless on HTTP 403 and uses it when it succeeds", async () => {
    const fetchImpl = vi.fn(
      async () => new Response("blocked", { status: 403 }),
    ) as unknown as typeof fetch;
    const fetchHeadless = vi.fn(
      async () => `<html><body><p>${"recovered ".repeat(80)}</p></body></html>`,
    );
    const fetchMirror = vi.fn(async () => "<p>mirror</p>");
    const result = await loadPage("https://ex.com/blocked", mirrorConfig(), {
      fetchImpl,
      env: tempEnv(),
      home: "/home/u",
      fetchHeadless,
      fetchMirror,
    });
    expect(result.source).toBe("headless");
    expect(result.usedHeadless).toBe(true);
    expect(fetchMirror).not.toHaveBeenCalled();
  });

  it("falls back to the reader mirror when headless is also blocked", async () => {
    const fetchImpl = vi.fn(
      async () => new Response("blocked", { status: 403 }),
    ) as unknown as typeof fetch;
    const fetchHeadless = vi.fn(async () => CF_BLOCK);
    const fetchMirror = vi.fn(
      async (url: string) =>
        `<html><body><p>${"mirrored content ".repeat(60)} for ${url}</p></body></html>`,
    );
    const result = await loadPage("https://ex.com/blocked", mirrorConfig(), {
      fetchImpl,
      env: tempEnv(),
      home: "/home/u",
      fetchHeadless,
      fetchMirror,
    });
    expect(fetchHeadless).toHaveBeenCalled();
    expect(fetchMirror).toHaveBeenCalledWith("https://ex.com/blocked", expect.anything());
    expect(result.source).toBe("mirror");
    expect(result.usedHeadless).toBe(false);
    expect(result.article.text).toContain("mirrored content");
    expect(result.url).toBe("https://ex.com/blocked");
  });

  it("uses the mirror directly when headless is disabled", async () => {
    const config = mirrorConfig();
    const disabled = { ...config, headless: { ...config.headless, enabled: false } };
    const fetchImpl = vi.fn(
      async () => new Response("blocked", { status: 403 }),
    ) as unknown as typeof fetch;
    const fetchHeadless = vi.fn(async () => "never");
    const fetchMirror = vi.fn(
      async () => `<html><body><p>${"mirror text ".repeat(60)}</p></body></html>`,
    );
    const result = await loadPage("https://ex.com/blocked", disabled, {
      fetchImpl,
      env: tempEnv(),
      home: "/home/u",
      fetchHeadless,
      fetchMirror,
    });
    expect(fetchHeadless).not.toHaveBeenCalled();
    expect(result.source).toBe("mirror");
  });

  it("fails with the HTTP status when the mirror is disabled", async () => {
    const config = defaultConfig();
    const disabled = { ...config, mirror: { ...config.mirror, enabled: false } };
    const fetchImpl = vi.fn(
      async () => new Response("blocked", { status: 403 }),
    ) as unknown as typeof fetch;
    await expect(
      loadPage("https://ex.com/blocked", disabled, {
        fetchImpl,
        env: tempEnv(),
        home: "/home/u",
        fetchHeadless: async () => CF_BLOCK,
      }),
    ).rejects.toThrow(/HTTP 403/);
  });

  it("caches mirrored pages so the next load is served from cache", async () => {
    const env = tempEnv();
    const fetchImpl = vi.fn(
      async () => new Response("blocked", { status: 403 }),
    ) as unknown as typeof fetch;
    const fetchMirror = vi.fn(
      async () => `<html><body><p>${"mirrored ".repeat(80)}</p></body></html>`,
    );
    const deps = {
      fetchImpl,
      env,
      home: "/home/u",
      fetchHeadless: async () => CF_BLOCK,
      fetchMirror,
      now: () => 5000,
    };
    const first = await loadPage("https://ex.com/blocked", mirrorConfig(), deps);
    expect(first.source).toBe("mirror");
    const second = await loadPage("https://ex.com/blocked", mirrorConfig(), {
      ...deps,
      now: () => 6000,
    });
    expect(second.fromCache).toBe(true);
    expect(second.source).toBe("http");
    expect(fetchMirror).toHaveBeenCalledTimes(1);
  });

  it("reports mirror failure in the combined error", async () => {
    const fetchImpl = vi.fn(
      async () => new Response("blocked", { status: 403 }),
    ) as unknown as typeof fetch;
    await expect(
      loadPage("https://ex.com/blocked", mirrorConfig(), {
        fetchImpl,
        env: tempEnv(),
        home: "/home/u",
        fetchHeadless: async () => CF_BLOCK,
        fetchMirror: async () => {
          throw new Error("mirror offline");
        },
      }),
    ).rejects.toThrow(/HTTP 403.*mirror offline/);
  });
});
