import { describe, expect, it, vi } from "vitest";
import { defaultConfig } from "../src/config/config.js";
import { fetchWithMirror } from "../src/fetch/mirror.js";

describe("fetchWithMirror", () => {
  it("rewrites through the Google Translate proxy by default", async () => {
    const fetchImpl = vi.fn(async () => {
      return new Response("<html><body><p>translated</p></body></html>", {
        status: 200,
        headers: { "content-type": "text/html" },
      });
    }) as unknown as typeof fetch;
    const result = await fetchWithMirror("https://medium.com/@u/post?a=1", defaultConfig(), {
      fetchImpl,
    });
    const call = (fetchImpl as unknown as { mock: { calls: Array<[string]> } }).mock.calls[0];
    expect(call?.[0]).toBe(
      "https://medium-com.translate.goog/@u/post?a=1&_x_tr_sl=auto&_x_tr_tl=en&_x_tr_hl=en",
    );
    expect(result.url).toBe("https://medium.com/@u/post?a=1");
    expect(result.html).toContain("translated");
  });

  it("requests the base URL prefixed with the target URL when configured", async () => {
    const fetchImpl = vi.fn(async () => {
      return new Response("<html><body><p>mirror content</p></body></html>", {
        status: 200,
        headers: { "content-type": "text/html" },
      });
    }) as unknown as typeof fetch;
    const config = {
      ...defaultConfig(),
      mirror: { enabled: true, baseUrl: "https://freedium.cfd/" },
    };
    const result = await fetchWithMirror("https://ex.com/a", config, { fetchImpl });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const call = (fetchImpl as unknown as { mock: { calls: Array<[string, RequestInit]> } }).mock
      .calls[0];
    expect(call?.[0]).toBe("https://freedium.cfd/https://ex.com/a");
    expect((call?.[1]?.headers as Record<string, string>)?.["user-agent"]).toBe("scrynet/0.1.0");
    expect(result.html).toContain("mirror content");
    expect(result.url).toBe("https://ex.com/a");
  });

  it("normalizes base URL slashes and rejects non-http targets", async () => {
    const fetchImpl = vi.fn(
      async () => new Response("<p>x</p>", { status: 200 }),
    ) as unknown as typeof fetch;
    const config = {
      ...defaultConfig(),
      mirror: { enabled: true, baseUrl: "https://read.example" },
    };
    await fetchWithMirror("https://ex.com/a", config, { fetchImpl });
    const call = (fetchImpl as unknown as { mock: { calls: Array<[string]> } }).mock.calls[0];
    expect(call?.[0]).toBe("https://read.example/https://ex.com/a");
    await expect(fetchWithMirror("ftp://ex.com/a", config, { fetchImpl })).rejects.toThrow(
      /Unsupported URL scheme/,
    );
  });

  it("reports mirror HTTP errors", async () => {
    const fetchImpl = vi.fn(
      async () => new Response("nope", { status: 502 }),
    ) as unknown as typeof fetch;
    await expect(
      fetchWithMirror("https://ex.com/a", defaultConfig(), { fetchImpl }),
    ).rejects.toThrow(/Reader mirror failed.*HTTP 502/);
  });
});
