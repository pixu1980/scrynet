import type { TwebConfig } from "../config/config.js";
import { type ExtractedPage, extractPage } from "../extract/readability.js";
import { fetchWithHeadless } from "./headless.js";
import { type FetchDeps, fetchPage } from "./http.js";

export interface LoadedPage {
  readonly url: string;
  readonly article: ExtractedPage;
  readonly usedHeadless: boolean;
  readonly warning?: string;
}

export interface PipelineDeps extends FetchDeps {
  readonly extract?: (html: string, pageUrl: string, selectors: readonly string[]) => ExtractedPage;
  readonly fetchHeadless?: (url: string, config: TwebConfig) => Promise<string>;
}

function textLength(page: ExtractedPage): number {
  return page.text.trim().length;
}

/**
 * Load a page over plain HTTP; when the extracted text falls under the
 * configured threshold and headless is enabled, retry with system Chrome.
 */
export async function loadPage(
  rawUrl: string,
  config: TwebConfig,
  deps: PipelineDeps = {},
): Promise<LoadedPage> {
  const extractImpl = deps.extract ?? extractPage;
  const headlessImpl = deps.fetchHeadless ?? fetchWithHeadless;
  const page = await fetchPage(rawUrl, config, deps);
  const article = extractImpl(page.body, page.url, config.blocklist);

  if (!config.headless.enabled || textLength(article) >= config.headless.thresholdChars) {
    return { url: page.url, article, usedHeadless: false };
  }

  try {
    const rendered = await headlessImpl(page.url, config);
    const renderedArticle = extractImpl(rendered, page.url, config.blocklist);
    if (textLength(renderedArticle) > textLength(article)) {
      return { url: page.url, article: renderedArticle, usedHeadless: true };
    }
    return {
      url: page.url,
      article,
      usedHeadless: false,
      warning: `Headless render produced no extra content for ${page.url}`,
    };
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    if (textLength(article) > 0) {
      return {
        url: page.url,
        article,
        usedHeadless: false,
        warning: `Headless fallback failed: ${reason}`,
      };
    }
    throw new Error(`Headless fallback failed for ${page.url}: ${reason}`);
  }
}
