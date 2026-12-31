import type { ScrynetConfig } from "../config/config.js";
import { MAX_BODY_BYTES } from "./http.js";
import { assertPublicUrl, resolveHostDns } from "./ssrf.js";
import { sanitizeUrl } from "./url.js";

export interface MirrorDeps {
  readonly fetchImpl?: typeof fetch;
  readonly resolveHost?: (hostname: string) => Promise<string[]>;
}

/** Rewrite a URL through the Google Translate web proxy (bypasses IP blocks). */
export function translateProxyUrl(target: string): string {
  const url = new URL(target);
  const host = `${url.hostname.replaceAll(".", "-")}.translate.goog`;
  url.searchParams.set("_x_tr_sl", "auto");
  url.searchParams.set("_x_tr_tl", "en");
  url.searchParams.set("_x_tr_hl", "en");
  return `https://${host}${url.pathname}${url.search}`;
}

/**
 * Build the mirror request URL: empty `mirror.baseUrl` uses the Google
 * Translate proxy rewrite; a custom baseUrl prefixes the target URL.
 */
export function mirrorRequestUrl(target: string, config: ScrynetConfig): string {
  if (config.mirror.baseUrl.length === 0) {
    return translateProxyUrl(target);
  }
  const base = config.mirror.baseUrl.endsWith("/")
    ? config.mirror.baseUrl
    : `${config.mirror.baseUrl}/`;
  return `${base}${target}`;
}

/**
 * Fetch a page through a reader mirror: either the Translate proxy rewrite or
 * a custom prefix mirror (e.g. https://freedium.cfd/<url>).
 */
export async function fetchWithMirror(
  rawUrl: string,
  config: ScrynetConfig,
  deps: MirrorDeps = {},
): Promise<{ url: string; html: string }> {
  const target = sanitizeUrl(rawUrl, config.trackingParams);
  if (!/^https?:\/\//i.test(target)) {
    throw new Error(`Reader mirror needs an http(s) URL, got ${rawUrl}`);
  }
  const mirrorUrl = mirrorRequestUrl(target, config);
  const resolveHost =
    deps.resolveHost ?? (deps.fetchImpl === undefined ? resolveHostDns : undefined);
  await assertPublicUrl(target, {
    label: "reader mirror",
    ...(resolveHost === undefined ? {} : { resolveHost }),
  });
  await assertPublicUrl(mirrorUrl, {
    label: "reader mirror",
    ...(resolveHost === undefined ? {} : { resolveHost }),
  });
  const fetchImpl = deps.fetchImpl ?? fetch;
  let response: Response;
  try {
    response = await fetchImpl(mirrorUrl, {
      redirect: "follow",
      headers: {
        "user-agent": config.userAgent,
        accept: "text/html,application/xhtml+xml;q=0.9,*/*;q=0.1",
      },
      signal: AbortSignal.timeout(config.fetch.timeoutMs),
    });
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new Error(`Reader mirror failed for ${target}: ${reason}`);
  }
  if (!response.ok) {
    throw new Error(`Reader mirror failed for ${target}: HTTP ${response.status}`);
  }
  const declaredLength = Number(response.headers.get("content-length") ?? Number.NaN);
  if (Number.isFinite(declaredLength) && declaredLength > MAX_BODY_BYTES) {
    throw new Error(`Reader mirror response too large for ${target}: ${declaredLength} bytes`);
  }
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (bytes.byteLength > MAX_BODY_BYTES) {
    throw new Error(`Reader mirror response too large for ${target}: ${bytes.byteLength} bytes`);
  }
  const html = new TextDecoder("utf-8").decode(bytes);
  if (html.trim().length === 0) {
    throw new Error(`Reader mirror returned an empty page for ${target}`);
  }
  return { url: target, html };
}
