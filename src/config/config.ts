import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import { validateKeymap } from "../tui/keymap.js";
import { VERSION } from "../version.js";
import { resolveConfigDir } from "./paths.js";

/** Selectors removed from every page before readability extraction. */
export const BUILTIN_BLOCKLIST: readonly string[] = [
  "script",
  "style",
  "noscript",
  "iframe",
  "embed",
  "object",
  "template",
  "ins",
  ".adsbygoogle",
  "[id^='google_ads']",
  "[id*='ad-slot']",
  "[class*='ad-banner']",
  "[class*='ad-container']",
  "[class*='sponsored']",
  "[class*='cookie-banner']",
  "[class*='consent-banner']",
  "[id*='cookie']",
  "#onetrust-banner-sdk",
  "[class*='social-share']",
  "[class*='newsletter']",
  "nav",
];

/** Query parameters stripped from every URL before fetching or navigating. */
export const BUILTIN_TRACKING_PARAMS: readonly string[] = [
  "utm_source",
  "utm_medium",
  "utm_campaign",
  "utm_term",
  "utm_content",
  "utm_id",
  "fbclid",
  "gclid",
  "dclid",
  "msclkid",
  "mc_eid",
  "igshid",
  "yclid",
  "twclid",
];

const ExtractorSchema = z
  .object({
    module: z.string().min(1).optional(),
    command: z.string().min(1).optional(),
    args: z.array(z.string()).optional(),
  })
  .refine((value) => (value.module !== undefined) !== (value.command !== undefined), {
    message: "extractor requires exactly one of module or command",
  });

const SiteOverrideSchema = z.object({
  headless: z.boolean().optional(),
  mirror: z.boolean().optional(),
  images: z.enum(["auto", "off"]).optional(),
  trackerStripping: z.boolean().optional(),
});

const SectionSchema = z.object({
  fetch: z
    .object({
      timeoutMs: z.number().int().positive(),
      rateLimitPerHostMs: z.number().int().nonnegative(),
      cacheTtlSeconds: z.number().int().nonnegative(),
      cacheMaxEntries: z.number().int().positive(),
      cacheMaxBytes: z.number().int().positive(),
      imagePrefetchTimeoutMs: z.number().int().positive(),
      imagePrefetchConcurrency: z.number().int().positive(),
      imagePrefetchMaxImages: z.number().int().positive(),
      imageCacheMaxEntries: z.number().int().positive(),
      imageCacheMaxBytes: z.number().int().positive(),
    })
    .partial()
    .optional(),
  headless: z
    .object({
      enabled: z.boolean(),
      thresholdChars: z.number().int().nonnegative(),
    })
    .partial()
    .optional(),
  mirror: z
    .object({
      enabled: z.boolean(),
      baseUrl: z
        .string()
        .url()
        .refine((value) => /^https?:\/\//i.test(value), {
          message: "mirror.baseUrl must be http(s)",
        }),
    })
    .partial()
    .optional(),
});

const ConfigFileSchema = SectionSchema.extend({
  userAgent: z.string().min(1).optional(),
  blocklist: z.array(z.string()).optional(),
  trackingParams: z.array(z.string()).optional(),
  keymap: z.record(z.string(), z.string()).optional(),
  readerMode: z.enum(["reader", "full"]).optional(),
  sites: z.record(z.string(), SiteOverrideSchema).optional(),
  extractor: ExtractorSchema.optional(),
});

export interface ExtractorConfig {
  readonly module?: string;
  readonly command?: string;
  readonly args?: readonly string[];
}

export interface SiteOverride {
  readonly headless?: boolean;
  readonly mirror?: boolean;
  readonly images?: "auto" | "off";
  readonly trackerStripping?: boolean;
}

export interface ScrynetConfig {
  readonly userAgent: string;
  readonly fetch: {
    readonly timeoutMs: number;
    readonly rateLimitPerHostMs: number;
    readonly cacheTtlSeconds: number;
    readonly cacheMaxEntries: number;
    readonly cacheMaxBytes: number;
    readonly imagePrefetchTimeoutMs: number;
    readonly imagePrefetchConcurrency: number;
    readonly imagePrefetchMaxImages: number;
    readonly imageCacheMaxEntries: number;
    readonly imageCacheMaxBytes: number;
  };
  readonly headless: {
    readonly enabled: boolean;
    readonly thresholdChars: number;
  };
  readonly mirror: {
    readonly enabled: boolean;
    readonly baseUrl: string;
  };
  readonly blocklist: readonly string[];
  readonly trackingParams: readonly string[];
  readonly keymap: Record<string, string>;
  readonly readerMode: "reader" | "full";
  readonly sites: Record<string, SiteOverride>;
  readonly images: "auto" | "off";
  readonly privateMode?: boolean;
  readonly extractor: ExtractorConfig | null;
}

export function defaultConfig(): ScrynetConfig {
  return {
    userAgent: `scrynet/${VERSION}`,
    fetch: {
      timeoutMs: 15000,
      rateLimitPerHostMs: 1000,
      cacheTtlSeconds: 3600,
      cacheMaxEntries: 200,
      cacheMaxBytes: 25 * 1024 * 1024,
      imagePrefetchTimeoutMs: 3000,
      imagePrefetchConcurrency: 5,
      imagePrefetchMaxImages: 50,
      imageCacheMaxEntries: 100,
      imageCacheMaxBytes: 20 * 1024 * 1024,
    },
    headless: { enabled: true, thresholdChars: 300 },
    mirror: { enabled: false, baseUrl: "" },
    blocklist: [...BUILTIN_BLOCKLIST],
    trackingParams: [...BUILTIN_TRACKING_PARAMS],
    keymap: {},
    readerMode: "reader",
    sites: {},
    images: "auto",
    extractor: null,
  };
}

function normalizeHost(host: string): string {
  return host.trim().toLowerCase().replace(/\.$/, "");
}

/** Strict validation for config.json site overrides. */
export function validateSiteOverrides(raw: unknown): Record<string, SiteOverride> {
  if (raw === undefined || raw === null) {
    return {};
  }
  if (typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error("Invalid sites: expected an object keyed by hostname");
  }
  const out: Record<string, SiteOverride> = {};
  for (const [host, value] of Object.entries(raw as Record<string, unknown>)) {
    const key = normalizeHost(host);
    if (key.length === 0 || !/^[a-z0-9.-]+$/.test(key)) {
      throw new Error(`Invalid site hostname: ${host}`);
    }
    if (typeof value !== "object" || value === null || Array.isArray(value)) {
      throw new Error(`Invalid site override for ${host}`);
    }
    const record = value as Record<string, unknown>;
    const override: {
      headless?: boolean;
      mirror?: boolean;
      images?: "auto" | "off";
      trackerStripping?: boolean;
    } = {};
    if (record.headless !== undefined) {
      if (typeof record.headless !== "boolean") {
        throw new Error(`Invalid headless override for ${host}`);
      }
      override.headless = record.headless;
    }
    if (record.mirror !== undefined) {
      if (typeof record.mirror !== "boolean") {
        throw new Error(`Invalid mirror override for ${host}`);
      }
      override.mirror = record.mirror;
    }
    if (record.images !== undefined) {
      if (record.images !== "auto" && record.images !== "off") {
        throw new Error(`Invalid images override for ${host}`);
      }
      override.images = record.images;
    }
    if (record.trackerStripping !== undefined) {
      if (typeof record.trackerStripping !== "boolean") {
        throw new Error(`Invalid trackerStripping override for ${host}`);
      }
      override.trackerStripping = record.trackerStripping;
    }
    out[key] = override;
  }
  return out;
}

/** Lenient site override normalization for persisted settings. */
export function normalizeSiteOverrides(raw: unknown): Record<string, SiteOverride> {
  try {
    return validateSiteOverrides(raw);
  } catch {
    if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
      return {};
    }
    const out: Record<string, SiteOverride> = {};
    for (const [host, value] of Object.entries(raw as Record<string, unknown>)) {
      try {
        Object.assign(out, validateSiteOverrides({ [host]: value }));
      } catch {
        // Drop invalid entries.
      }
    }
    return out;
  }
}

export function hostnameForUrl(rawUrl: string): string | null {
  try {
    const candidate = /^[a-z][a-z0-9+.-]*:/i.test(rawUrl) ? rawUrl : `https://${rawUrl}`;
    return normalizeHost(new URL(candidate).hostname);
  } catch {
    return null;
  }
}

function formatIssues(error: z.ZodError): string {
  return error.issues
    .map((issue) => `${issue.path.join(".") || "(root)"}: ${issue.message}`)
    .join("; ");
}

/** Validate a raw JSON object and merge it over the defaults. */
export function parseConfig(raw: unknown): ScrynetConfig {
  const base = defaultConfig();
  const result = ConfigFileSchema.safeParse(raw);
  if (!result.success) {
    throw new Error(`Invalid config: ${formatIssues(result.error)}`);
  }
  const parsed = result.data;
  const keymap = validateKeymap(parsed.keymap);
  const sites = validateSiteOverrides(parsed.sites);
  const extractor: ExtractorConfig | null =
    parsed.extractor === undefined
      ? null
      : {
          ...(parsed.extractor.module === undefined ? {} : { module: parsed.extractor.module }),
          ...(parsed.extractor.command === undefined ? {} : { command: parsed.extractor.command }),
          ...(parsed.extractor.args === undefined ? {} : { args: [...parsed.extractor.args] }),
        };
  return {
    userAgent: parsed.userAgent ?? base.userAgent,
    fetch: {
      timeoutMs: parsed.fetch?.timeoutMs ?? base.fetch.timeoutMs,
      rateLimitPerHostMs: parsed.fetch?.rateLimitPerHostMs ?? base.fetch.rateLimitPerHostMs,
      cacheTtlSeconds: parsed.fetch?.cacheTtlSeconds ?? base.fetch.cacheTtlSeconds,
      cacheMaxEntries: parsed.fetch?.cacheMaxEntries ?? base.fetch.cacheMaxEntries,
      cacheMaxBytes: parsed.fetch?.cacheMaxBytes ?? base.fetch.cacheMaxBytes,
      imagePrefetchTimeoutMs:
        parsed.fetch?.imagePrefetchTimeoutMs ?? base.fetch.imagePrefetchTimeoutMs,
      imagePrefetchConcurrency:
        parsed.fetch?.imagePrefetchConcurrency ?? base.fetch.imagePrefetchConcurrency,
      imagePrefetchMaxImages:
        parsed.fetch?.imagePrefetchMaxImages ?? base.fetch.imagePrefetchMaxImages,
      imageCacheMaxEntries: parsed.fetch?.imageCacheMaxEntries ?? base.fetch.imageCacheMaxEntries,
      imageCacheMaxBytes: parsed.fetch?.imageCacheMaxBytes ?? base.fetch.imageCacheMaxBytes,
    },
    headless: {
      enabled: parsed.headless?.enabled ?? base.headless.enabled,
      thresholdChars: parsed.headless?.thresholdChars ?? base.headless.thresholdChars,
    },
    mirror: {
      enabled: parsed.mirror?.enabled ?? base.mirror.enabled,
      baseUrl: parsed.mirror?.baseUrl ?? base.mirror.baseUrl,
    },
    blocklist: [...base.blocklist, ...(parsed.blocklist ?? [])],
    trackingParams: [...base.trackingParams, ...(parsed.trackingParams ?? [])],
    keymap,
    readerMode: parsed.readerMode ?? base.readerMode,
    sites,
    images: base.images,
    extractor,
  };
}

/** Load the user config from the XDG config dir, or defaults when absent. */
export function loadConfig(
  env: NodeJS.ProcessEnv = process.env,
  home: string = homedir(),
): ScrynetConfig {
  const file = join(resolveConfigDir(env, home), "config.json");
  if (!existsSync(file)) {
    return defaultConfig();
  }
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(file, "utf8"));
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new Error(`Invalid config at ${file}: ${reason}`);
  }
  return parseConfig(raw);
}
