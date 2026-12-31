import { chromium } from "playwright-core";
import type { ScrynetConfig } from "../config/config.js";
import { assertPublicUrl, isPrivateHost, resolveHostDns } from "./ssrf.js";

/** Known advertising and analytics hosts blocked in the headless path. */
export const TRACKER_HOSTS: readonly string[] = [
  "doubleclick.net",
  "googlesyndication.com",
  "google-analytics.com",
  "googletagmanager.com",
  "googleadservices.com",
  "facebook.net",
  "hotjar.com",
  "segment.io",
  "mixpanel.com",
  "amplitude.com",
  "taboola.com",
  "outbrain.com",
];

export const trackerHosts = TRACKER_HOSTS;

const BLOCKED_RESOURCE_TYPES = new Set([
  "image",
  "font",
  "stylesheet",
  "media",
  "websocket",
  "manifest",
]);

/** Heavy subresources and known tracker hosts are aborted; document, scripts and XHR pass. */
export function shouldBlockRequest(url: string, resourceType: string): boolean {
  if (BLOCKED_RESOURCE_TYPES.has(resourceType.toLowerCase())) {
    return true;
  }
  try {
    const host = new URL(url).hostname.toLowerCase();
    return TRACKER_HOSTS.some((domain) => host === domain || host.endsWith(`.${domain}`));
  } catch {
    return false;
  }
}

export interface RouteLike {
  request(): { url(): string; resourceType(): string };
  abort(): Promise<void> | void;
  continue(): Promise<void> | void;
}

export interface PageLike {
  route(pattern: string, handler: (route: RouteLike) => void | Promise<void>): Promise<void> | void;
  goto(url: string, options: { waitUntil: string; timeout: number }): Promise<unknown>;
  waitForLoadState(state: string, options?: { timeout?: number }): Promise<unknown>;
  content(): Promise<string>;
}

export interface BrowserLike {
  newPage(options?: { userAgent?: string }): Promise<PageLike>;
  close(): Promise<void>;
}

export interface HeadlessDeps {
  readonly launch?: (options: { channel: string; headless: boolean }) => Promise<BrowserLike>;
  readonly resolveHost?: (hostname: string) => Promise<string[]>;
}

async function defaultLaunch(options: {
  channel: string;
  headless: boolean;
}): Promise<BrowserLike> {
  const browser = await chromium.launch(options);
  return browser as unknown as BrowserLike;
}

/** Render a page in system Chrome, stripping heavy subresources and trackers. */
export async function fetchWithHeadless(
  url: string,
  config: ScrynetConfig,
  deps: HeadlessDeps = {},
): Promise<string> {
  const launch = deps.launch ?? defaultLaunch;
  const resolveHost = deps.resolveHost ?? (deps.launch === undefined ? resolveHostDns : undefined);
  await assertPublicUrl(url, {
    label: "headless",
    ...(resolveHost === undefined ? {} : { resolveHost }),
  });
  let browser: BrowserLike;
  try {
    browser = await launch({ channel: "chrome", headless: true });
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new Error(
      `Headless fallback unavailable for ${url}: ${reason}. Install Google Chrome or set headless.enabled=false in config.`,
    );
  }
  try {
    const page = await browser.newPage({ userAgent: config.userAgent });
    await page.route("**/*", async (route) => {
      const request = route.request();
      let privateRequest = false;
      try {
        privateRequest = isPrivateHost(new URL(request.url()).hostname);
      } catch {
        privateRequest = true;
      }
      if (privateRequest || shouldBlockRequest(request.url(), request.resourceType())) {
        await route.abort();
      } else {
        await route.continue();
      }
    });
    await page.goto(url, { waitUntil: "domcontentloaded", timeout: config.fetch.timeoutMs });
    try {
      await page.waitForLoadState("networkidle", { timeout: 3000 });
    } catch {
      // Network idle is a nicety: proceed with whatever rendered.
    }
    return await page.content();
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new Error(`Headless fallback failed for ${url}: ${reason}`);
  } finally {
    await browser.close();
  }
}
