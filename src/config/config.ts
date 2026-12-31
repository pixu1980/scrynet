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

const SectionSchema = z.object({
  fetch: z
    .object({
      timeoutMs: z.number().int().positive(),
      rateLimitPerHostMs: z.number().int().nonnegative(),
      cacheTtlSeconds: z.number().int().nonnegative(),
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
});

export interface ScrynetConfig {
  readonly userAgent: string;
  readonly fetch: {
    readonly timeoutMs: number;
    readonly rateLimitPerHostMs: number;
    readonly cacheTtlSeconds: number;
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
}

export function defaultConfig(): ScrynetConfig {
  return {
    userAgent: `scrynet/${VERSION}`,
    fetch: { timeoutMs: 15000, rateLimitPerHostMs: 1000, cacheTtlSeconds: 3600 },
    headless: { enabled: true, thresholdChars: 300 },
    mirror: { enabled: true, baseUrl: "" },
    blocklist: [...BUILTIN_BLOCKLIST],
    trackingParams: [...BUILTIN_TRACKING_PARAMS],
    keymap: {},
    readerMode: "reader",
  };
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
  return {
    userAgent: parsed.userAgent ?? base.userAgent,
    fetch: {
      timeoutMs: parsed.fetch?.timeoutMs ?? base.fetch.timeoutMs,
      rateLimitPerHostMs: parsed.fetch?.rateLimitPerHostMs ?? base.fetch.rateLimitPerHostMs,
      cacheTtlSeconds: parsed.fetch?.cacheTtlSeconds ?? base.fetch.cacheTtlSeconds,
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
