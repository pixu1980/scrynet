import { BRAND } from "../brand.js";
import { stripControlChars } from "../sanitize.js";

export const MIN_SPLASH_MS = 500;

export interface StartupOutput {
  readonly isTTY?: boolean;
  readonly columns?: number;
  write(text: string): unknown;
}

export interface StartupTask {
  readonly label: string;
  run(): Promise<unknown> | unknown;
}

export interface StartupOptions {
  readonly tasks: readonly StartupTask[];
  readonly output?: StartupOutput;
  readonly env?: NodeJS.ProcessEnv;
  readonly now?: () => number;
  readonly sleep?: (ms: number) => Promise<void>;
  readonly minVisibleMs?: number;
}

export function brandWordmark(columns: number): string {
  if (columns >= 52) {
    return BRAND.marks.wide;
  }
  if (columns >= 28) {
    return BRAND.marks.compact;
  }
  return BRAND.marks.micro;
}

function supportsColor(env: NodeJS.ProcessEnv, isTTY: boolean): boolean {
  return isTTY && !("NO_COLOR" in env) && env.TERM !== "dumb";
}

function paint(value: string, code: string, color: boolean): string {
  return color ? `\x1b[${code}m${value}\x1b[0m` : value;
}

export function startupBanner(columns: number, color: boolean): string {
  return `${paint(brandWordmark(columns), "92", color)}\n${paint(BRAND.name, "92", color)}\n${paint(BRAND.tagline, "37", color)}\n\n`;
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

/**
 * Show the branded startup screen on stderr while real initializers run.
 * Keeps the screen visible for at least minVisibleMs (default 500 ms), with
 * plain ASCII output for NO_COLOR / TERM=dumb.
 */
export async function runStartupScreen(options: StartupOptions): Promise<unknown[]> {
  const output = options.output ?? process.stderr;
  const env = options.env ?? process.env;
  const now = options.now ?? Date.now;
  const sleep = options.sleep ?? defaultSleep;
  const width = Math.max(1, output.columns ?? 80);
  const isTTY = output.isTTY !== false;
  const color = supportsColor(env, isTTY);
  const started = now();
  output.write(startupBanner(width, color));
  const results: unknown[] = [];
  for (const task of options.tasks) {
    const label = stripControlChars(task.label);
    output.write(`${paint(`[..] ${label}`, "2", color)}\n`);
    try {
      const result = await task.run();
      results.push(result);
      output.write(`${paint(`[OK] ${label}`, "92", color)}\n`);
    } catch (error) {
      output.write(`${paint(`[FAIL] ${label}`, "91", color)}\n`);
      throw error;
    }
  }
  const minMs = options.minVisibleMs ?? MIN_SPLASH_MS;
  const elapsed = now() - started;
  if (elapsed < minMs) {
    await sleep(minMs - elapsed);
  }
  return results;
}
