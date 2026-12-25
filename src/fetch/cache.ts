import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export interface CachedPage {
  readonly url: string;
  readonly status: number;
  readonly contentType: string;
  readonly body: string;
  readonly fetchedAt: number;
}

function cacheKey(url: string): string {
  return createHash("sha256").update(url).digest("hex");
}

function cacheFile(baseDir: string, url: string): string {
  return join(baseDir, "cache", `${cacheKey(url)}.json`);
}

/** Read a cached page when it exists and is within the TTL. */
export function readCache(
  baseDir: string,
  url: string,
  ttlSeconds: number,
  now: () => number = Date.now,
): CachedPage | null {
  if (ttlSeconds <= 0) {
    return null;
  }
  const file = cacheFile(baseDir, url);
  if (!existsSync(file)) {
    return null;
  }
  try {
    const parsed = JSON.parse(readFileSync(file, "utf8")) as Partial<CachedPage>;
    if (
      typeof parsed.url !== "string" ||
      typeof parsed.status !== "number" ||
      typeof parsed.contentType !== "string" ||
      typeof parsed.body !== "string" ||
      typeof parsed.fetchedAt !== "number"
    ) {
      return null;
    }
    if (parsed.url !== url || now() - parsed.fetchedAt > ttlSeconds * 1000) {
      return null;
    }
    return {
      url: parsed.url,
      status: parsed.status,
      contentType: parsed.contentType,
      body: parsed.body,
      fetchedAt: parsed.fetchedAt,
    };
  } catch {
    return null;
  }
}

/** Persist a fetched page to the cache directory. */
export function writeCache(baseDir: string, entry: CachedPage): void {
  const dir = join(baseDir, "cache");
  mkdirSync(dir, { recursive: true });
  writeFileSync(cacheFile(baseDir, entry.url), JSON.stringify(entry));
}
