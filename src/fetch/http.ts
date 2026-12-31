import { homedir } from "node:os";
import type { ScrynetConfig } from "../config/config.js";
import { resolveStateDir } from "../config/paths.js";
import type { CachedPage } from "./cache.js";
import { readCache, writeCache } from "./cache.js";
import { assertPublicUrl, resolveHostDns } from "./ssrf.js";
import { sanitizeUrl } from "./url.js";

export const MAX_BODY_BYTES = 10 * 1024 * 1024;

export class HttpStatusError extends Error {
  readonly status: number;

  constructor(url: string, status: number) {
    super(`Fetch failed for ${url}: HTTP ${status}`);
    this.name = "HttpStatusError";
    this.status = status;
  }
}

/** Decode a response body honoring Content-Type charset and meta charset. */
export function decodeHtmlBytes(bytes: Uint8Array, contentType: string): string {
  const headerMatch = /charset\s*=\s*["']?([\w-]+)/i.exec(contentType);
  let label = headerMatch?.[1]?.toLowerCase() ?? "";
  if (label.length === 0) {
    const head = Buffer.from(bytes.subarray(0, 2048)).toString("latin1");
    const meta = /<meta[^>]+charset\s*=\s*["']?([\w-]+)/i.exec(head);
    label = meta?.[1]?.toLowerCase() ?? "";
  }
  if (label.length === 0 || label === "utf-8" || label === "utf8") {
    return new TextDecoder("utf-8").decode(bytes);
  }
  try {
    return new TextDecoder(label).decode(bytes);
  } catch {
    return new TextDecoder("utf-8").decode(bytes);
  }
}

export interface FetchedPage {
  readonly url: string;
  readonly status: number;
  readonly contentType: string;
  readonly body: string;
  readonly fromCache: boolean;
}

export interface FetchDeps {
  readonly fetchImpl?: typeof fetch;
  readonly env?: NodeJS.ProcessEnv;
  readonly home?: string;
  readonly now?: () => number;
  readonly sleep?: (ms: number) => Promise<void>;
  readonly resolveHost?: (hostname: string) => Promise<string[]>;
}

const lastHitByHost = new Map<string, number>();

/** Reset the per-host rate limiter (tests). */
export function resetRateLimits(): void {
  lastHitByHost.clear();
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

async function waitForHost(
  host: string,
  limitMs: number,
  now: () => number,
  sleep: (ms: number) => Promise<void>,
): Promise<void> {
  if (limitMs <= 0) {
    return;
  }
  const last = lastHitByHost.get(host);
  if (last !== undefined) {
    const wait = limitMs - (now() - last);
    if (wait > 0) {
      await sleep(wait);
    }
  }
  lastHitByHost.set(host, now());
}

function isHtmlType(contentType: string): boolean {
  const type = contentType.split(";")[0]?.trim().toLowerCase() ?? "";
  return (
    type === "text/html" ||
    type === "application/xhtml+xml" ||
    type === "application/rss+xml" ||
    type === "application/atom+xml" ||
    type === "application/xml" ||
    type === "text/xml" ||
    type === ""
  );
}

/** Fetch a page as text over plain HTTP. Never executes page scripts. */
export async function fetchPage(
  rawUrl: string,
  config: ScrynetConfig,
  deps: FetchDeps = {},
): Promise<FetchedPage> {
  const fetchImpl = deps.fetchImpl ?? fetch;
  const env = deps.env ?? process.env;
  const home = deps.home ?? homedir();
  const now = deps.now ?? Date.now;
  const sleep = deps.sleep ?? defaultSleep;

  const url = sanitizeUrl(rawUrl, config.trackingParams);
  const resolveHost =
    deps.resolveHost ?? (deps.fetchImpl === undefined ? resolveHostDns : undefined);
  await assertPublicUrl(url, {
    label: "page",
    ...(resolveHost === undefined ? {} : { resolveHost }),
  });
  const stateDir = resolveStateDir(env, home);

  const cached =
    config.privateMode === true
      ? null
      : readCache(stateDir, url, config.fetch.cacheTtlSeconds, now);
  if (cached) {
    return {
      url: cached.url,
      status: cached.status,
      contentType: cached.contentType,
      body: cached.body,
      fromCache: true,
    };
  }

  const host = new URL(url).host;
  await waitForHost(host, config.fetch.rateLimitPerHostMs, now, sleep);

  let response: Response;
  try {
    response = await fetchImpl(url, {
      redirect: "follow",
      headers: {
        "user-agent": config.userAgent,
        accept: "text/html,application/xhtml+xml,text/plain;q=0.9,*/*;q=0.1",
      },
      signal: AbortSignal.timeout(config.fetch.timeoutMs),
    });
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new Error(`Failed to fetch ${url}: ${reason}`);
  }

  const contentType = response.headers.get("content-type") ?? "";
  if (!response.ok) {
    throw new HttpStatusError(url, response.status);
  }
  const type = contentType.split(";")[0]?.trim().toLowerCase() ?? "";
  if (type !== "" && !isHtmlType(type) && type !== "text/plain" && type !== "text/markdown") {
    throw new Error(`Unsupported content type for ${url}: ${contentType}`);
  }

  const declaredLength = Number(response.headers.get("content-length") ?? Number.NaN);
  if (Number.isFinite(declaredLength) && declaredLength > MAX_BODY_BYTES) {
    throw new Error(`Response too large for ${url}: ${declaredLength} bytes`);
  }
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (bytes.byteLength > MAX_BODY_BYTES) {
    throw new Error(`Response too large for ${url}: ${bytes.byteLength} bytes`);
  }
  const body = decodeHtmlBytes(bytes, contentType);
  const entry: CachedPage = {
    url: response.url !== "" ? response.url : url,
    status: response.status,
    contentType,
    body,
    fetchedAt: now(),
  };
  if (config.privateMode !== true) {
    writeCache(stateDir, entry, config.fetch.cacheTtlSeconds, {
      maxEntries: config.fetch.cacheMaxEntries,
      maxBytes: config.fetch.cacheMaxBytes,
    });
  }

  return {
    url: entry.url,
    status: entry.status,
    contentType: entry.contentType,
    body: entry.body,
    fromCache: false,
  };
}
