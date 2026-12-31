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

export interface ImageCacheLimits {
  readonly maxEntries?: number;
  readonly maxBytes?: number;
}

export interface ImageCacheEntryMeta {
  readonly url: string;
  readonly fetchedAt: number;
  readonly size: number;
}

function imageDir(baseDir: string): string {
  return join(baseDir, "image-cache");
}

function keyFor(url: string): string {
  return createHash("sha256").update(url).digest("hex");
}

function dataFile(baseDir: string, url: string): string {
  return join(imageDir(baseDir), `${keyFor(url)}.img`);
}

function metaFile(baseDir: string, url: string): string {
  return join(imageDir(baseDir), `${keyFor(url)}.json`);
}

export function readImageCache(
  baseDir: string,
  url: string,
  ttlSeconds: number,
  now: () => number = Date.now,
): Uint8Array | null {
  if (ttlSeconds <= 0) {
    return null;
  }
  const meta = metaFile(baseDir, url);
  const data = dataFile(baseDir, url);
  if (!existsSync(meta) || !existsSync(data)) {
    return null;
  }
  try {
    const parsed = JSON.parse(readFileSync(meta, "utf8")) as Partial<ImageCacheEntryMeta>;
    if (
      parsed.url !== url ||
      typeof parsed.fetchedAt !== "number" ||
      now() - parsed.fetchedAt > ttlSeconds * 1000
    ) {
      return null;
    }
    return new Uint8Array(readFileSync(data));
  } catch {
    return null;
  }
}

export function invalidateImageCache(baseDir: string, url: string): void {
  for (const file of [dataFile(baseDir, url), metaFile(baseDir, url)]) {
    try {
      if (existsSync(file)) {
        unlinkSync(file);
      }
    } catch {
      // Best effort.
    }
  }
}

export function pruneImageCache(
  baseDir: string,
  limits: ImageCacheLimits = {},
  ttlSeconds = 0,
  now: () => number = Date.now,
): void {
  const dir = imageDir(baseDir);
  if (!existsSync(dir)) {
    return;
  }
  const maxEntries = limits.maxEntries ?? 100;
  const maxBytes = limits.maxBytes ?? 20 * 1024 * 1024;
  const cutoff = ttlSeconds > 0 ? now() - ttlSeconds * 1000 : null;
  const entries: Array<{ data: string; meta: string; size: number; fetchedAt: number }> = [];
  for (const name of readdirSync(dir)) {
    if (!name.endsWith(".json")) {
      continue;
    }
    const metaPath = join(dir, name);
    const dataPath = join(dir, name.replace(/\.json$/, ".img"));
    try {
      const parsed = JSON.parse(readFileSync(metaPath, "utf8")) as Partial<ImageCacheEntryMeta>;
      const fetchedAt = typeof parsed.fetchedAt === "number" ? parsed.fetchedAt : 0;
      if (!existsSync(dataPath)) {
        unlinkSync(metaPath);
        continue;
      }
      if (cutoff !== null && fetchedAt < cutoff) {
        unlinkSync(metaPath);
        unlinkSync(dataPath);
        continue;
      }
      entries.push({ data: dataPath, meta: metaPath, size: statSync(dataPath).size, fetchedAt });
    } catch {
      try {
        unlinkSync(metaPath);
        if (existsSync(dataPath)) unlinkSync(dataPath);
      } catch {
        // Best effort.
      }
    }
  }
  let totalBytes = entries.reduce((sum, item) => sum + item.size, 0);
  entries.sort((a, b) => a.fetchedAt - b.fetchedAt);
  while (entries.length > maxEntries || totalBytes > maxBytes) {
    const victim = entries.shift();
    if (victim === undefined) {
      break;
    }
    try {
      unlinkSync(victim.data);
      unlinkSync(victim.meta);
      totalBytes -= victim.size;
    } catch {
      // Best effort.
    }
  }
}

export function writeImageCache(
  baseDir: string,
  url: string,
  bytes: Uint8Array,
  ttlSeconds: number,
  limits: ImageCacheLimits = {},
  now: () => number = Date.now,
): void {
  const dir = imageDir(baseDir);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  try {
    chmodSync(dir, 0o700);
  } catch {
    // Best effort.
  }
  const meta: ImageCacheEntryMeta = { url, fetchedAt: now(), size: bytes.length };
  const data = dataFile(baseDir, url);
  const metaPath = metaFile(baseDir, url);
  writeFileSync(data, bytes, { mode: 0o600 });
  writeFileSync(metaPath, JSON.stringify(meta), { mode: 0o600 });
  for (const file of [data, metaPath]) {
    try {
      chmodSync(file, 0o600);
    } catch {
      // Best effort.
    }
  }
  pruneImageCache(baseDir, limits, ttlSeconds, now);
}

export function clearImageCache(baseDir: string): void {
  try {
    rmSync(imageDir(baseDir), { recursive: true, force: true });
  } catch {
    // Best effort.
  }
}
