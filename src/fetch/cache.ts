import { createHash } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { clearImageCache } from "./imageCache.js";

export interface CacheLimits {
  readonly maxEntries?: number;
  readonly maxBytes?: number;
}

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
      try {
        unlinkSync(file);
      } catch {
        // Best effort expired invalidation.
      }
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

interface CacheFileInfo {
  readonly file: string;
  readonly size: number;
  readonly fetchedAt: number;
}

function pruneCacheFiles(
  dir: string,
  target: string,
  limits: CacheLimits,
  cutoff: number | null,
): void {
  const maxEntries = limits.maxEntries ?? 200;
  const maxBytes = limits.maxBytes ?? 25 * 1024 * 1024;
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return;
  }
  const entries: CacheFileInfo[] = [];
  for (const name of names) {
    if (!name.endsWith(".json")) {
      continue;
    }
    const file = join(dir, name);
    try {
      const parsed = JSON.parse(readFileSync(file, "utf8")) as Partial<CachedPage>;
      const fetchedAt = typeof parsed.fetchedAt === "number" ? parsed.fetchedAt : 0;
      if (file !== target && cutoff !== null && fetchedAt < cutoff) {
        unlinkSync(file);
        continue;
      }
      entries.push({ file, size: statSync(file).size, fetchedAt });
    } catch {
      // Ignore corrupt cache files during pruning.
      if (file !== target) {
        try {
          unlinkSync(file);
        } catch {
          // Best effort.
        }
      }
    }
  }
  let totalBytes = entries.reduce((sum, item) => sum + item.size, 0);
  entries.sort((a, b) => a.fetchedAt - b.fetchedAt);
  while (entries.length > 0 && (entries.length > maxEntries || totalBytes > maxBytes)) {
    const victim = entries.shift();
    if (victim === undefined) {
      break;
    }
    if (victim.file === target && entries.length > 0) {
      entries.push(victim);
      entries.sort((a, b) => a.fetchedAt - b.fetchedAt);
      const next = entries.shift();
      if (next !== undefined) {
        try {
          unlinkSync(next.file);
          totalBytes -= next.size;
        } catch {
          // Best effort.
        }
      }
      continue;
    }
    try {
      unlinkSync(victim.file);
      totalBytes -= victim.size;
    } catch {
      // Best effort.
    }
  }
}

/** Persist a fetched page to the cache directory and prune expired/LRU entries. */
export function writeCache(
  baseDir: string,
  entry: CachedPage,
  ttlSeconds = 0,
  limits: CacheLimits = {},
): void {
  const dir = join(baseDir, "cache");
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  try {
    chmodSync(dir, 0o700);
  } catch {
    // Best effort.
  }
  const target = cacheFile(baseDir, entry.url);
  writeFileSync(target, JSON.stringify(entry), { mode: 0o600 });
  try {
    chmodSync(target, 0o600);
  } catch {
    // Best effort.
  }
  const cutoff = ttlSeconds > 0 ? entry.fetchedAt - ttlSeconds * 1000 : null;
  pruneCacheFiles(dir, target, limits, cutoff);
}

/** Prune cached pages by TTL/size limits (LRU oldest fetchedAt first). */
export function pruneCache(
  baseDir: string,
  limits: CacheLimits = {},
  ttlSeconds = 0,
  now: () => number = Date.now,
): void {
  const dir = join(baseDir, "cache");
  pruneCacheFiles(dir, "", limits, ttlSeconds > 0 ? now() - ttlSeconds * 1000 : null);
}

/** Invalidate one cached page URL. */
export function invalidateCache(baseDir: string, url: string): void {
  const file = cacheFile(baseDir, url);
  try {
    if (existsSync(file)) {
      unlinkSync(file);
    }
  } catch {
    // Best effort removal.
  }
}

/** Remove all cached pages and images from the XDG state cache directory. */
export function clearCache(baseDir: string): void {
  try {
    rmSync(join(baseDir, "cache"), { recursive: true, force: true });
  } catch {
    // Best effort removal.
  }
  clearImageCache(baseDir);
}
