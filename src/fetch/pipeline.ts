import { homedir } from "node:os";
import type { ScrynetConfig } from "../config/config.js";
import { resolveStateDir } from "../config/paths.js";
import {
  discoverFeedLinks,
  type FeedLink,
  isFeedDocument,
  parseFeedDocument,
} from "../extract/feed.js";
import { type ExtractorPluginDeps, runExtractorPlugin } from "../extract/plugin.js";
import { type ExtractedPage, extractPage } from "../extract/readability.js";
import { writeCache } from "./cache.js";
import { fetchWithHeadless } from "./headless.js";
import { type FetchDeps, fetchPage, HttpStatusError } from "./http.js";
import { fetchWithMirror } from "./mirror.js";
import { resolveHostDns } from "./ssrf.js";
import { sanitizeUrl } from "./url.js";

export type PageSource = "http" | "headless" | "mirror";

export interface LoadedPage {
  readonly url: string;
  readonly article: ExtractedPage;
  readonly usedHeadless: boolean;
  readonly source?: PageSource;
  readonly fromCache?: boolean;
  readonly warning?: string;
  readonly feeds?: readonly FeedLink[];
}

export interface PipelineDeps extends FetchDeps {
  readonly extract?: (
    html: string,
    pageUrl: string,
    selectors: readonly string[],
    mode?: "reader" | "full",
  ) => ExtractedPage;
  readonly fetchHeadless?: (url: string, config: ScrynetConfig) => Promise<string>;
  readonly fetchMirror?: (url: string, config: ScrynetConfig) => Promise<string>;
  readonly extractorDeps?: ExtractorPluginDeps;
}

const BLOCKED_STATUSES = new Set([401, 403, 429, 503]);

function textLength(page: ExtractedPage): number {
  return page.text.trim().length;
}

/** Detect Cloudflare/bot block pages that come back with an HTTP 200 or 403. */
export function isBlockedPage(html: string): boolean {
  const titleMatch = /<title[^>]*>([^<]*)<\/title>/i.exec(html);
  const title = (titleMatch?.[1] ?? "").toLowerCase();
  if (
    title.includes("attention required") ||
    title.includes("just a moment") ||
    title.includes("access denied")
  ) {
    return true;
  }
  return /sorry, you have been blocked|you are unable to access|performing security verification|esecuzione della verifica di sicurezza|verifica di sicurezza|failed to render this page|cf-error-details/i.test(
    html,
  );
}

function cacheMirroredPage(
  deps: PipelineDeps,
  url: string,
  html: string,
  ttlSeconds: number,
  config: ScrynetConfig,
): void {
  if (config.privateMode === true) {
    return;
  }
  try {
    const env = deps.env ?? process.env;
    const home = deps.home ?? homedir();
    const now = deps.now ?? Date.now;
    writeCache(
      resolveStateDir(env, home),
      {
        url,
        status: 200,
        contentType: "text/html",
        body: html,
        fetchedAt: now(),
      },
      ttlSeconds,
      {
        maxEntries: config.fetch.cacheMaxEntries,
        maxBytes: config.fetch.cacheMaxBytes,
      },
    );
  } catch {
    // Caching is best effort.
  }
}

/**
 * Load a page: plain HTTP first, then system Chrome headless when blocked or
 * under the text threshold, then a reader mirror when the site is still
 * blocked (Cloudflare firewall pages).
 */
export async function loadPage(
  rawUrl: string,
  config: ScrynetConfig,
  deps: PipelineDeps = {},
): Promise<LoadedPage> {
  const extractImpl = deps.extract ?? extractPage;
  const extractWithPlugin = async (
    html: string,
    url: string,
    selectors: readonly string[],
    mode: "reader" | "full" = "reader",
  ): Promise<ExtractedPage> => {
    if (config.extractor !== null) {
      return runExtractorPlugin(
        config.extractor,
        { html, url, selectors, mode },
        deps.extractorDeps ?? {},
      );
    }
    return extractImpl(html, url, selectors, mode);
  };
  const resolveHost =
    deps.resolveHost ?? (deps.fetchImpl === undefined ? resolveHostDns : undefined);
  const headlessImpl =
    deps.fetchHeadless ??
    ((url: string, config: ScrynetConfig) =>
      fetchWithHeadless(url, config, {
        ...(resolveHost === undefined ? {} : { resolveHost }),
      }));
  const mirrorImpl =
    deps.fetchMirror ??
    (async (url: string, config: ScrynetConfig) =>
      (
        await fetchWithMirror(url, config, {
          ...(resolveHost === undefined ? {} : { resolveHost }),
        })
      ).html);

  let pageUrl = rawUrl;
  let blockedReason = "";
  let httpArticle: ExtractedPage | null = null;

  try {
    const page = await fetchPage(rawUrl, config, deps);
    pageUrl = page.url;
    if (isFeedDocument(page.body, page.contentType)) {
      return {
        url: page.url,
        article: parseFeedDocument(page.body, page.url),
        usedHeadless: false,
        source: "http",
        fromCache: page.fromCache,
        feeds: [],
      };
    }
    const feeds = discoverFeedLinks(page.body, page.url);
    httpArticle = await extractWithPlugin(page.body, page.url, config.blocklist, config.readerMode);
    if (isBlockedPage(page.body)) {
      blockedReason = `Blocked page returned by ${page.url}`;
    } else if (
      !config.headless.enabled ||
      textLength(httpArticle) >= config.headless.thresholdChars
    ) {
      return {
        url: page.url,
        article: httpArticle,
        usedHeadless: false,
        source: "http",
        fromCache: page.fromCache,
        feeds,
      };
    } else {
      try {
        const rendered = await headlessImpl(page.url, config);
        if (isBlockedPage(rendered)) {
          blockedReason = `Headless render of ${page.url} hit a block page`;
        } else {
          const renderedArticle = extractImpl(
            rendered,
            page.url,
            config.blocklist,
            config.readerMode,
          );
          if (textLength(renderedArticle) > textLength(httpArticle)) {
            return {
              url: page.url,
              article: renderedArticle,
              usedHeadless: true,
              source: "headless",
              fromCache: false,
            };
          }
          return {
            url: page.url,
            article: httpArticle,
            usedHeadless: false,
            source: "http",
            fromCache: page.fromCache,
            warning: `Headless render produced no extra content for ${page.url}`,
            feeds,
          };
        }
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error);
        if (textLength(httpArticle) > 0) {
          return {
            url: page.url,
            article: httpArticle,
            usedHeadless: false,
            source: "http",
            fromCache: page.fromCache,
            warning: `Headless fallback failed: ${reason}`,
            feeds,
          };
        }
        throw new Error(`Headless fallback failed for ${page.url}: ${reason}`);
      }
    }
  } catch (error) {
    if (error instanceof HttpStatusError && BLOCKED_STATUSES.has(error.status)) {
      blockedReason = `HTTP ${error.status} for ${rawUrl}`;
    } else {
      throw error;
    }
  }

  // Blocked by the site: try headless once, then the reader mirror.
  if (config.headless.enabled) {
    try {
      const rendered = await headlessImpl(pageUrl, config);
      if (!isBlockedPage(rendered)) {
        const article = await extractWithPlugin(
          rendered,
          pageUrl,
          config.blocklist,
          config.readerMode,
        );
        if (textLength(article) > 0) {
          return {
            url: pageUrl,
            article,
            usedHeadless: true,
            source: "headless",
            fromCache: false,
          };
        }
        blockedReason += "; headless render produced no content";
      } else {
        blockedReason += "; headless also blocked";
      }
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      blockedReason += `; headless failed: ${reason}`;
    }
  }

  let mirrorError: string | null = null;
  if (config.mirror.enabled) {
    let target = rawUrl;
    try {
      target = sanitizeUrl(rawUrl, config.trackingParams);
      const mirroredHtml = await mirrorImpl(target, config);
      const article = await extractWithPlugin(
        mirroredHtml,
        target,
        config.blocklist,
        config.readerMode,
      );
      if (!isBlockedPage(mirroredHtml) && textLength(article) > 0) {
        cacheMirroredPage(deps, target, mirroredHtml, config.fetch.cacheTtlSeconds, config);
        return {
          url: target,
          article,
          usedHeadless: false,
          source: "mirror",
          fromCache: false,
        };
      }
      mirrorError = "mirror returned no readable content";
    } catch (error) {
      mirrorError = error instanceof Error ? error.message : String(error);
    }
  }

  const suffix = mirrorError === null ? "" : `; reader mirror failed: ${mirrorError}`;
  throw new Error(`Could not load ${rawUrl}: ${blockedReason}${suffix}`);
}
