import { BRAND } from "../brand.js";
import { stripControlChars } from "../sanitize.js";

export const MIN_SPLASH_MS = 800;
const SPINNER = ["|", "/", "-", "\\"] as const;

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
}

interface TaskStatus {
  readonly label: string;
  readonly state: "pending" | "running" | "ok" | "fail";
  readonly spinner: string;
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

/** Full-screen rows for the TUI loading view (plain text when color=false). */
export function splashLines(
  columns: number,
  rows: number,
  statuses: readonly TaskStatus[],
  color: boolean,
): string[] {
  const mark = brandWordmark(columns);
  const logoLines = mark.split("\n").map((line) => paint(line, "92", color));
  const head = [
    ...logoLines,
    paint(BRAND.name, "92", color),
    paint(BRAND.tagline, "37", color),
    "",
  ];
  const spinner = statuses.find((status) => status.state === "running");
  const taskLines = statuses.map((status) => {
    const label = stripControlChars(status.label);
    if (status.state === "ok") {
      return `  ${paint(`[OK] ${label}`, "92", color)}`;
    }
    if (status.state === "fail") {
      return `  ${paint(`[FAIL] ${label}`, "91", color)}`;
    }
    if (status.state === "running") {
      return `  ${paint(`[${status.spinner}] ${label}`, "2", color)}`;
    }
    return `  [ ] ${label}`;
  });
  const content = [...head, ...taskLines];
  if (spinner !== undefined) {
    content.push("", `  ${paint("Loading...", "37", color)}`);
  }
  const top = Math.max(0, Math.floor((rows - content.length) / 2));
  const frame = Array.from({ length: rows }, () => "");
  content.forEach((line, index) => {
    const target = top + index;
    if (target >= 0 && target < rows) {
      frame[target] = line;
    }
  });
  return frame;
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

/**
 * Full-screen ScryNet loading view inside the alternate screen. Runs real
 * initializers, keeps the view visible at least minVisibleMs (default 800 ms)
 * counted from the first full-screen paint, and writes nothing to stderr.
 * NO_COLOR / TERM=dumb use plain ASCII without SGR color codes. Non-TTY
 * outputs get a plain, escape-free stream (and runCli never calls this path).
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
  const statuses: TaskStatus[] = options.tasks.map((task) => ({
    label: task.label,
    state: "pending",
    spinner: SPINNER[0] ?? "|",
  }));
  let spinnerIndex = 0;
  let firstPaintAt: number | null = null;

  const render = () => {
    if (!tty) {
      return;
    }
    const lines = splashLines(columns, rows, statuses, color);
    output.write(`\x1b[H${lines.join("\r\n")}`);
    if (firstPaintAt === null) {
      firstPaintAt = now();
    }
  };
  const paintPlain = (text: string) => {
    output.write(text);
  };

  if (tty) {
    output.write("\x1b[?1049h\x1b[?25l\x1b[2J");
  }
  const results: unknown[] = [];
  let failed = false;
  let failure: unknown = null;
  for (let index = 0; index < options.tasks.length; index += 1) {
    const task = options.tasks[index];
    const status = statuses[index];
    if (task === undefined || status === undefined) {
      continue;
    }
    statuses[index] = { ...status, state: "running", spinner: SPINNER[spinnerIndex++] ?? "|" };
    if (tty) {
      render();
    } else {
      paintPlain(`[..] ${stripControlChars(task.label)}\n`);
    }
    let spinnerTimer: ReturnType<typeof setInterval> | undefined;
    if (tty) {
      spinnerTimer = setInterval(() => {
        const current = statuses[index];
        if (current?.state === "running") {
          statuses[index] = {
            ...current,
            spinner: SPINNER[spinnerIndex++ % SPINNER.length] ?? "|",
          };
          render();
        }
      }, 100);
    }
    try {
      const result = await task.run();
      results.push(result);
      if (spinnerTimer !== undefined) {
        clearInterval(spinnerTimer);
      }
      statuses[index] = { ...(statuses[index] ?? status), state: "ok" };
      if (tty) {
        render();
      } else {
        paintPlain(`[OK] ${stripControlChars(task.label)}\n`);
      }
    } catch (error) {
      if (spinnerTimer !== undefined) {
        clearInterval(spinnerTimer);
      }
      statuses[index] = { ...(statuses[index] ?? status), state: "fail" };
      failed = true;
      failure = error;
      if (tty) {
        render();
      } else {
        paintPlain(`[FAIL] ${stripControlChars(task.label)}\n`);
      }
      break;
    }
  }
  const startedAt = firstPaintAt ?? now();
  if (!failed) {
    const elapsed = now() - startedAt;
    if (elapsed < minMs) {
      await sleep(minMs - elapsed);
    }
  }
  if (tty) {
    output.write("\x1b[?25h\x1b[?1049l");
  }
  if (failed) {
    throw failure instanceof Error ? failure : new Error(String(failure));
  }
  return results;
}
