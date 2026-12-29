import { BRAND } from "../brand.js";
import { stripControlChars } from "../sanitize.js";

export const MIN_SPLASH_MS = 2000;
const SPINNER = ["|", "/", "-", "\\"] as const;
const ANIMATION_TICK_MS = 100;

export interface StartupOutput {
  readonly isTTY?: boolean;
  readonly columns?: number;
  readonly rows?: number;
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
  readonly reducedMotion?: boolean;
}

interface TaskStatus {
  readonly label: string;
  readonly state: "pending" | "running" | "ok" | "fail";
  readonly spinner: string;
}

interface SplashContentLine {
  readonly text: string;
  readonly role: "brand" | "secondary" | "muted" | "error" | "success" | "plain";
}

const ROLE_CODES: Record<Exclude<SplashContentLine["role"], "plain">, string> = {
  brand: "92",
  secondary: "37",
  muted: "2",
  error: "91",
  success: "92",
};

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

/** Number of tasks revealed at a given elapsed time (first visible at t=0). */
export function visibleTaskCount(elapsedMs: number, total: number, minVisibleMs: number): number {
  if (total <= 0) {
    return 0;
  }
  if (minVisibleMs <= 0 || elapsedMs <= 0) {
    return 1;
  }
  const interval = minVisibleMs / total;
  return Math.max(1, Math.min(total, 1 + Math.floor(elapsedMs / interval)));
}

function taskLine(status: TaskStatus): SplashContentLine {
  const label = stripControlChars(status.label);
  if (status.state === "ok") {
    return { text: `[OK] ${label}`, role: "success" };
  }
  if (status.state === "fail") {
    return { text: `[FAIL] ${label}`, role: "error" };
  }
  if (status.state === "running") {
    return { text: `[${status.spinner}] ${label}`, role: "muted" };
  }
  return { text: `[ ] ${label}`, role: "plain" };
}

/** Full-screen rows for the centered TUI loading view (plain when color=false). */
export function splashLines(
  columns: number,
  rows: number,
  statuses: readonly TaskStatus[],
  color: boolean,
  revealedCount: number = statuses.length,
): string[] {
  const cols = Math.max(1, Math.floor(columns));
  const rowCount = Math.max(1, Math.floor(rows));
  const mark = brandWordmark(cols);
  const logoLines = mark.split("\n");
  const revealed = Math.max(0, Math.min(statuses.length, revealedCount));
  const content: SplashContentLine[] = [
    ...logoLines.map((text) => ({ text, role: "brand" as const })),
    { text: BRAND.name, role: "brand" },
    { text: BRAND.tagline, role: "secondary" },
    { text: "", role: "plain" },
    ...statuses.map((status, index) =>
      index < revealed ? taskLine(status) : { text: "", role: "plain" as const },
    ),
  ];
  const taskWidths = statuses.map((status) => 7 + stripControlChars(status.label).length);
  const blockWidth = Math.max(
    0,
    ...logoLines.map((line) => line.length),
    BRAND.name.length,
    BRAND.tagline.length,
    ...taskWidths,
  );
  const left = blockWidth < cols ? Math.floor((cols - blockWidth) / 2) : 0;
  const top = content.length < rowCount ? Math.floor((rowCount - content.length) / 2) : 0;
  const frame = Array.from({ length: rowCount }, () => "");
  content.forEach((line, index) => {
    const target = top + index;
    if (target >= rowCount) {
      return;
    }
    const available = Math.max(0, cols - left);
    const clipped = line.text.length > available ? line.text.slice(0, available) : line.text;
    const padded = `${" ".repeat(left)}${clipped}`;
    frame[target] =
      color && line.role !== "plain" ? paint(padded, ROLE_CODES[line.role], true) : padded;
  });
  return frame;
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

/**
 * Full-screen centered ScryNet loading view inside the alternate screen.
 * Tasks run for real while the task list is revealed one item at a time
 * across minVisibleMs (default 2000 ms) from the first full-screen paint.
 * NO_COLOR / TERM=dumb use plain ASCII; nothing is written to stderr.
 */
export async function runStartupSplash(options: StartupOptions): Promise<unknown[]> {
  const output = options.output ?? process.stdout;
  const env = options.env ?? process.env;
  const now = options.now ?? Date.now;
  const sleep = options.sleep ?? defaultSleep;
  const columns = Math.max(1, output.columns ?? 80);
  const rows = Math.max(1, output.rows ?? 24);
  const tty = output.isTTY === true;
  const color = supportsColor(env, tty);
  const minMs = options.minVisibleMs ?? MIN_SPLASH_MS;
  const reducedMotion = options.reducedMotion === true;
  const statuses: TaskStatus[] = options.tasks.map((task) => ({
    label: task.label,
    state: "pending",
    spinner: SPINNER[0] ?? "|",
  }));
  const results: unknown[] = [];
  let failed = false;
  let failure: unknown = null;

  const paintFrame = (elapsed: number) => {
    if (!tty) {
      return;
    }
    const revealed =
      failed || reducedMotion ? statuses.length : visibleTaskCount(elapsed, statuses.length, minMs);
    const lines = splashLines(columns, rows, statuses, color, revealed);
    output.write(`\x1b[H${lines.join("\r\n")}`);
  };
  const updateSpinners = (elapsed: number) => {
    if (reducedMotion) {
      return;
    }
    const spinner = SPINNER[Math.floor(elapsed / ANIMATION_TICK_MS) % SPINNER.length] ?? "|";
    for (let index = 0; index < statuses.length; index += 1) {
      const status = statuses[index];
      if (status?.state === "running") {
        statuses[index] = { ...status, spinner };
      }
    }
  };

  const runTasks = async (): Promise<void> => {
    for (let index = 0; index < options.tasks.length; index += 1) {
      const task = options.tasks[index];
      const status = statuses[index];
      if (task === undefined || status === undefined) {
        continue;
      }
      statuses[index] = { ...status, state: "running", spinner: SPINNER[0] ?? "|" };
      try {
        const result = await task.run();
        results.push(result);
        statuses[index] = { ...(statuses[index] ?? status), state: "ok" };
      } catch (error) {
        statuses[index] = { ...(statuses[index] ?? status), state: "fail" };
        failed = true;
        failure = error;
        return;
      }
    }
  };

  if (!tty) {
    for (const task of options.tasks) {
      output.write(`[..] ${stripControlChars(task.label)}\n`);
      try {
        const result = await task.run();
        results.push(result);
        output.write(`[OK] ${stripControlChars(task.label)}\n`);
      } catch (error) {
        output.write(`[FAIL] ${stripControlChars(task.label)}\n`);
        throw error;
      }
    }
    await sleep(minMs);
    return results;
  }

  output.write("\x1b[?1049h\x1b[?25l\x1b[2J");
  paintFrame(0);
  const firstPaintAt = now();
  const runner = runTasks();
  let exited = false;
  while (!exited) {
    const elapsed = now() - firstPaintAt;
    const allDone = statuses.every((status) => status.state === "ok" || status.state === "fail");
    if (failed) {
      updateSpinners(elapsed);
      paintFrame(elapsed);
      break;
    }
    if (allDone && elapsed >= minMs) {
      updateSpinners(elapsed);
      paintFrame(elapsed);
      exited = true;
      break;
    }
    await sleep(ANIMATION_TICK_MS);
    const tickElapsed = now() - firstPaintAt;
    updateSpinners(tickElapsed);
    paintFrame(tickElapsed);
    if (failed) {
      break;
    }
    if (statuses.every((status) => status.state === "ok") && tickElapsed >= minMs) {
      break;
    }
  }
  await runner;
  output.write("\x1b[?25h\x1b[?1049l");
  if (failed) {
    throw failure instanceof Error ? failure : new Error(String(failure));
  }
  return results;
}
