import { homedir } from "node:os";
import type { ScrynetConfig } from "../config/config.js";
import { resolveStateDir } from "../config/paths.js";
import { readImageCache, writeImageCache } from "./imageCache.js";
import { assertPublicUrl, isPrivateHost } from "./ssrf.js";
import { sanitizeUrl } from "./url.js";

export { isPrivateHost };

export interface ImageDeps {
  readonly fetchImpl?: typeof fetch;
  readonly maxBytes?: number;
  readonly resolveHost?: (hostname: string) => Promise<string[]>;
  readonly env?: NodeJS.ProcessEnv;
  readonly home?: string;
  readonly now?: () => number;
}

/** Download an image with a size cap. Refuses non-image content types. */
export async function fetchImage(
  rawUrl: string,
  config: ScrynetConfig,
  deps: ImageDeps = {},
): Promise<Uint8Array> {
  const fetchImpl = deps.fetchImpl ?? fetch;
  const maxBytes = deps.maxBytes ?? 5 * 1024 * 1024;
  const env = deps.env ?? process.env;
  const home = deps.home ?? homedir();
  const now = deps.now ?? Date.now;
  const stateDir = resolveStateDir(env, home);
  const cacheEnabled =
    config.privateMode !== true && (deps.env !== undefined || deps.home !== undefined);
  const url = sanitizeUrl(rawUrl, config.trackingParams);
  const host = new URL(url).hostname;
  if (cacheEnabled) {
    const cachedImage = readImageCache(stateDir, url, config.fetch.cacheTtlSeconds, now);
    if (cachedImage !== null) {
      return cachedImage;
    }
  }
  if (isPrivateHost(host)) {
    throw new Error(`Refusing to fetch image from private host: ${host}`);
  }
  await assertPublicUrl(url, {
    label: "image",
    ...(deps.resolveHost === undefined ? {} : { resolveHost: deps.resolveHost }),
  });

  let response: Response;
  try {
    response = await fetchImpl(url, {
      redirect: "follow",
      headers: { "user-agent": config.userAgent, accept: "image/*" },
      signal: AbortSignal.timeout(config.fetch.timeoutMs),
    });
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new Error(`Failed to fetch image ${url}: ${reason}`);
  }
  if (!response.ok) {
    throw new Error(`Failed to fetch image ${url}: HTTP ${response.status}`);
  }
  const type =
    (response.headers.get("content-type") ?? "").split(";")[0]?.trim().toLowerCase() ?? "";
  if (!type.startsWith("image/")) {
    throw new Error(`Not an image for ${url}: ${type.length > 0 ? type : "unknown content type"}`);
  }
  const declared = Number(response.headers.get("content-length") ?? Number.NaN);
  if (Number.isFinite(declared) && declared > maxBytes) {
    throw new Error(`Image too large for ${url}: ${declared} bytes`);
  }
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (bytes.length > maxBytes) {
    throw new Error(`Image too large for ${url}: ${bytes.length} bytes`);
  }
  if (bytes.length === 0) {
    throw new Error(`Empty image for ${url}`);
  }
  if (cacheEnabled) {
    writeImageCache(
      stateDir,
      url,
      bytes,
      config.fetch.cacheTtlSeconds,
      {
        maxEntries: config.fetch.imageCacheMaxEntries,
        maxBytes: config.fetch.imageCacheMaxBytes,
      },
      now,
    );
  }
  return bytes;
}
