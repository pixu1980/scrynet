import { BRAND } from "../brand.js";
import { stripControlChars } from "../sanitize.js";

export const MIN_SPLASH_MS = 1000;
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
): string[] {
  const cols = Math.max(1, Math.floor(columns));
  const rowCount = Math.max(1, Math.floor(rows));
  const mark = brandWordmark(cols);
  const logoLines = mark.split("\n");
  const content: SplashContentLine[] = [
    ...logoLines.map((text) => ({ text, role: "brand" as const })),
    { text: BRAND.name, role: "brand" },
    { text: BRAND.tagline, role: "secondary" },
    { text: "", role: "plain" },
    ...statuses.map(taskLine),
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
