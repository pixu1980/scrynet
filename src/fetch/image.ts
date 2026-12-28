import type { ScrynetConfig } from "../config/config.js";
import { sanitizeUrl } from "./url.js";

function isPrivateIpv4(host: string): boolean {
  const parts = host.split(".");
  if (parts.length !== 4) {
    return false;
  }
  const octets = parts.map((part) => Number(part));
  if (octets.some((value) => !Number.isInteger(value) || value < 0 || value > 255)) {
    return false;
  }
  const [a, b] = octets as [number, number, number, number];
  if (a === 0 && b === 0 && octets[2] === 0 && octets[3] === 0) {
    return true;
  }
  if (a === 127) {
    return true;
  }
  if (a === 10) {
    return true;
  }
  if (a === 172 && b >= 16 && b <= 31) {
    return true;
  }
  if (a === 192 && b === 168) {
    return true;
  }
  if (a === 169 && b === 254) {
    return true;
  }
  return false;
}

/** True for literal loopback, private or link-local hosts (no DNS lookup). */
export function isPrivateHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (host === "localhost" || host.endsWith(".localhost")) {
    return true;
  }
  if (host.includes(":")) {
    if (host === "::1") {
      return true;
    }
    if (host.startsWith("::ffff:")) {
      return isPrivateIpv4(host.slice("::ffff:".length));
    }
    const firstGroup = host.split(":")[0] ?? "";
    const first = Number.parseInt(firstGroup, 16);
    if (Number.isFinite(first)) {
      if ((first & 0xfe00) === 0xfc00) {
        return true;
      }
      if ((first & 0xffc0) === 0xfe80) {
        return true;
      }
    }
    return false;
  }
  return isPrivateIpv4(host);
}

export interface ImageDeps {
  readonly fetchImpl?: typeof fetch;
  readonly maxBytes?: number;
}

/** Download an image with a size cap. Refuses non-image content types. */
export async function fetchImage(
  rawUrl: string,
  config: ScrynetConfig,
  deps: ImageDeps = {},
): Promise<Uint8Array> {
  const fetchImpl = deps.fetchImpl ?? fetch;
  const maxBytes = deps.maxBytes ?? 5 * 1024 * 1024;
  const url = sanitizeUrl(rawUrl, config.trackingParams);
  const host = new URL(url).hostname;
  if (isPrivateHost(host)) {
    throw new Error(`Refusing to fetch image from private host: ${host}`);
  }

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
  return bytes;
}
