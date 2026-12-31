import { lookup } from "node:dns/promises";
import { isIP } from "node:net";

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
  if (a === 127 || a === 10 || a === 0) {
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
  if (a === 100 && b >= 64 && b <= 127) {
    return true;
  }
  return false;
}

/** True for literal loopback, private or link-local hosts. */
export function isPrivateHost(hostname: string): boolean {
  const host = hostname
    .toLowerCase()
    .replace(/^\[|\]$/g, "")
    .replace(/\.$/, "");
  if (host === "localhost" || host.endsWith(".localhost")) {
    return true;
  }
  if (host.includes(":")) {
    if (host === "::" || host === "::1") {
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
      if ((first & 0xff00) === 0xff00) {
        return true;
      }
    }
    return false;
  }
  return isPrivateIpv4(host);
}

/** Default DNS resolver used by real network fetches. */
export async function resolveHostDns(hostname: string): Promise<string[]> {
  const results = await lookup(hostname, { all: true });
  return results.map((result) => result.address);
}

export interface SsrfDeps {
  readonly resolveHost?: (hostname: string) => Promise<string[]>;
  readonly label?: string;
}

/** Reject URLs targeting private/loopback/link-local hosts (literal or DNS). */
export async function assertPublicUrl(rawUrl: string, deps: SsrfDeps = {}): Promise<void> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error(`Invalid URL: ${rawUrl}`);
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error(`Unsupported URL scheme: ${parsed.protocol}`);
  }
  const host = parsed.hostname
    .toLowerCase()
    .replace(/^\[|\]$/g, "")
    .replace(/\.$/, "");
  const label = deps.label ?? "page";
  if (isPrivateHost(host)) {
    throw new Error(`Refusing to fetch ${label} from private host: ${host}`);
  }
  if (deps.resolveHost !== undefined && isIP(host) === 0) {
    let addresses: string[];
    try {
      addresses = await deps.resolveHost(host);
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      throw new Error(`Could not resolve ${host} for ${label}: ${reason}`);
    }
    for (const address of addresses) {
      if (isPrivateHost(address)) {
        throw new Error(`Refusing to fetch ${label} from private host: ${host} (${address})`);
      }
    }
  }
}
