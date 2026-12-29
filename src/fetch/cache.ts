import { createHash } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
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

/** Persist a fetched page to the cache directory and prune expired entries. */
export function writeCache(baseDir: string, entry: CachedPage, ttlSeconds = 0): void {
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
  if (ttlSeconds <= 0) {
    return;
  }
  const cutoff = entry.fetchedAt - ttlSeconds * 1000;
  for (const name of readdirSync(dir)) {
    if (!name.endsWith(".json")) {
      continue;
    }
    const file = join(dir, name);
    if (file === target) {
      continue;
    }
    try {
      const parsed = JSON.parse(readFileSync(file, "utf8")) as Partial<CachedPage>;
      if (typeof parsed.fetchedAt === "number" && parsed.fetchedAt < cutoff) {
        unlinkSync(file);
      }
    } catch {
      // Ignore corrupt cache files during pruning.
    }
  }
}

/** Remove all cached pages from the XDG state cache directory. */
export function clearCache(baseDir: string): void {
  try {
    rmSync(join(baseDir, "cache"), { recursive: true, force: true });
  } catch {
    // Best effort removal.
  }
}
