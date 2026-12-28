import { URL } from "node:url";

/** Normalize a user-typed address to an absolute http(s) URL. */
export function normalizeUrl(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    throw new Error("Empty URL");
  }
  const parsed = /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed)
    ? new URL(trimmed)
    : new URL(`https://${trimmed}`);
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error(`Unsupported URL scheme: ${parsed.protocol}`);
  }
  return parsed.href;
}

/**
 * Remove tracking query parameters and the fragment.
 * Params match exactly, or by prefix when the pattern ends with `*`.
 */
export function sanitizeUrl(raw: string, trackingParams: readonly string[]): string {
  const url = new URL(normalizeUrl(raw));
  const patterns = trackingParams.map((param) => param.trim()).filter((param) => param.length > 0);
  for (const key of [...url.searchParams.keys()]) {
    const hit = patterns.some((pattern) =>
      pattern.endsWith("*")
        ? key.startsWith(pattern.slice(0, -1))
        : key.toLowerCase() === pattern.toLowerCase(),
    );
    if (hit) {
      url.searchParams.delete(key);
    }
  }
  url.hash = "";
  return url.href;
}

/** Resolve an in-page link against the page URL. Returns null for non-http(s) schemes. */
export function resolveLink(base: string, href: string): string | null {
  const value = href.trim();
  if (value.length === 0 || value.startsWith("#")) {
    return null;
  }
  let resolved: URL;
  try {
    resolved = new URL(value, base);
  } catch {
    return null;
  }
  if (resolved.protocol !== "http:" && resolved.protocol !== "https:") {
    return null;
  }
  return resolved.href;
}
