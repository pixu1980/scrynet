import {
  deleteAllKittyImages,
  deleteAllKittyPlacements,
  type ImageProtocol,
  wrapTmuxPassthrough,
} from "../render/images.js";
import type { App, ScreenRow } from "./app.js";

const ESC = "\x1b[";

/** True for terminals that understand the kitty keyboard protocol. */
export function supportsKittyKeyboard(env: NodeJS.ProcessEnv): boolean {
  const term = (env.TERM ?? "").toLowerCase();
  const program = (env.TERM_PROGRAM ?? "").toLowerCase();
  return (
    (env.KITTY_WINDOW_ID ?? "").length > 0 ||
    term.includes("kitty") ||
    program === "ghostty" ||
    program === "wezterm" ||
    program.startsWith("foot")
  );
}

/** Batch a frame inside a synchronized update so images do not flicker. */
export function syncFrame(frame: string): string {
  return `\x1b[?2026h${frame}\x1b[?2026l`;
}

/** Stable signature of image rows/positions so unchanged images are not repainted. */
export function imageSignature(rows: readonly ScreenRow[]): string {
  const parts: string[] = [];
  rows.forEach((row, index) => {
    if (row.image !== null) {
      parts.push(`${index}:${row.col ?? 1}:${row.image}`);
    }
  });
  return parts.join("|");
}

export interface ImagePaintDecision {
  readonly signature: string;
  readonly drawImages: boolean;
  readonly clear: boolean;
}

/**
 * Decide whether to clear/repaint images for the next frame. Clearing must
 * happen whenever old images could still be on screen, even if the new page
 * has none.
 */
export function imagePaintDecision(
  rows: readonly ScreenRow[],
  lastSignature: string,
  hadImagesOnScreen: boolean,
): ImagePaintDecision {
  const signature = imageSignature(rows);
  const drawImages = signature !== lastSignature;
  const hasImages = rows.some((row) => row.image !== null);
  return {
    signature,
    drawImages,
    clear: drawImages && (hasImages || hadImagesOnScreen),
  };
}

/** Frame-change guard: skip identical repaints (e.g. wheel at scroll end). */
export function nextFrame(
  previous: string,
  next: string,
): { readonly frame: string; readonly changed: boolean } {
  return { frame: next, changed: previous !== next };
}

/** Terminal size with sane fallbacks when the TTY reports zero or nothing. */
export function terminalSize(
  columns: number | undefined,
  rows: number | undefined,
): { cols: number; rows: number } {
  return {
    cols: columns !== undefined && columns > 0 ? columns : 80,
    rows: rows !== undefined && rows > 0 ? rows : 24,
  };
}

/** Serialize screen rows into terminal escape sequences. */
export function frameString(
  rows: readonly ScreenRow[],
  width: number,
  clearImages = "",
  drawImages = true,
): string {
  let out = `${ESC}H${clearImages}`;
  rows.forEach((row, index) => {
    const bar = row.bar === undefined ? "" : `${ESC}${index + 1};${width}H${row.bar}`;
    if (row.image !== null && !drawImages) {
      if (bar.length > 0) {
        out += bar;
      }
      return;
    }
    out += `${ESC}${index + 1};1H${ESC}2K`;
    if (row.image !== null && row.overlay !== true) {
      if (bar.length > 0) {
        out += bar;
      }
      return;
    }
    if (row.text.includes("\x1b[")) {
      out += row.text;
    } else {
      out += row.text.length > width ? row.text.slice(0, width) : row.text;
    }
    if (bar.length > 0) {
      out += bar;
    }
  });
  if (drawImages) {
    // Paint images after every text row so line clears and later rows cannot wipe them.
    rows.forEach((row, index) => {
      if (row.image !== null) {
        out += `${ESC}${index + 1};${row.col ?? 1}H${row.image}`;
      }
    });
  }
  return out;
}

function rowsEqual(a: ScreenRow, b: ScreenRow): boolean {
  return (
    a.text === b.text &&
    a.image === b.image &&
    a.col === b.col &&
    a.bar === b.bar &&
    a.overlay === b.overlay
  );
}

function rowsEqualIgnoringBar(a: ScreenRow, b: ScreenRow): boolean {
  return a.text === b.text && a.image === b.image && a.col === b.col && a.overlay === b.overlay;
}

interface Placement {
  readonly row: number;
  readonly col: number;
  readonly command: string;
}

function collectPlacements(rows: readonly ScreenRow[]): Placement[] {
  const placements: Placement[] = [];
  rows.forEach((row, index) => {
    if (row.image !== null) {
      placements.push({ row: index, col: (row.col ?? 1) - 1, command: row.image });
    }
  });
  return placements;
}

function placementKey(placement: Placement): string {
  return `${placement.row}:${placement.col}:${placement.command}`;
}

function writeRowText(out: string[], row: ScreenRow, rowIndex: number, width: number): void {
  const bar = row.bar === undefined ? "" : `${ESC}${rowIndex + 1};${width}H${row.bar}`;
  out.push(`${ESC}${rowIndex + 1};1H${ESC}2K`);
  if (row.image !== null && row.overlay !== true) {
    if (bar.length > 0) {
      out.push(bar);
    }
    return;
  }
  if (row.text.includes("\x1b[")) {
    out.push(row.text);
  } else {
    out.push(row.text.length > width ? row.text.slice(0, width) : row.text);
  }
  if (bar.length > 0) {
    out.push(bar);
  }
}

export interface DifferentialFrameOptions {
  readonly rows: readonly ScreenRow[];
  readonly previousRows: readonly ScreenRow[];
  readonly width: number;
  readonly protocol: ImageProtocol;
  readonly tmux?: boolean;
}

export interface DifferentialFrameResult {
  readonly frame: string;
  readonly changed: boolean;
}

/**
 * Compose a minimal frame diff. Text rows are written only when changed;
 * unchanged Kitty placements stay on screen, changed/removed placements are
 * deleted individually at their old cell and visible new placements are drawn
 * as lightweight placement commands. No uploads or payloads are emitted here.
 */
export function composeDifferentialFrame(
  options: DifferentialFrameOptions,
): DifferentialFrameResult {
  const { rows, previousRows, width, protocol, tmux = false } = options;
  const parts: string[] = [];
  for (let index = 0; index < rows.length; index += 1) {
    const row = rows[index];
    if (row === undefined) {
      continue;
    }
    const previous = previousRows[index];
    if (previous !== undefined && rowsEqual(previous, row)) {
      continue;
    }
    if (previous !== undefined && rowsEqualIgnoringBar(previous, row)) {
      if (row.bar !== undefined) {
        parts.push(`${ESC}${index + 1};${width}H${row.bar}`);
      }
      continue;
    }
    writeRowText(parts, row, index, width);
  }

  const oldPlacements = collectPlacements(previousRows);
  const newPlacements = collectPlacements(rows);
  const oldUsed = new Array<boolean>(oldPlacements.length).fill(false);
  const newKept = new Array<boolean>(newPlacements.length).fill(false);
  for (let newIndex = 0; newIndex < newPlacements.length; newIndex += 1) {
    const candidate = newPlacements[newIndex];
    if (candidate === undefined) {
      continue;
    }
    const newRow = rows[candidate.row];
    const oldRow = previousRows[candidate.row];
    if (
      newRow === undefined ||
      oldRow === undefined ||
      oldRow.image === null ||
      oldRow.image !== candidate.command ||
      (oldRow.col ?? 1) - 1 !== candidate.col ||
      oldRow.text !== newRow.text ||
      oldRow.overlay !== newRow.overlay
    ) {
      continue;
    }
    const key = placementKey(candidate);
    const oldIndex = oldPlacements.findIndex(
      (placement, index) => !oldUsed[index] && placementKey(placement) === key,
    );
    if (oldIndex >= 0) {
      oldUsed[oldIndex] = true;
      newKept[newIndex] = true;
    }
  }

  if (protocol === "kitty") {
    const deleteAtCursor = tmux
      ? wrapTmuxPassthrough("\x1b_Ga=d,d=c,q=2\x1b\\")
      : "\x1b_Ga=d,d=c,q=2\x1b\\";
    for (let index = 0; index < oldPlacements.length; index += 1) {
      if (oldUsed[index] === true) {
        continue;
      }
      const placement = oldPlacements[index];
      if (placement === undefined) {
        continue;
      }
      parts.push(`${ESC}${placement.row + 1};${placement.col + 1}H${deleteAtCursor}`);
    }
  }
  for (let index = 0; index < newPlacements.length; index += 1) {
    if (newKept[index] === true) {
      continue;
    }
    const placement = newPlacements[index];
    if (placement === undefined) {
      continue;
    }
    parts.push(`${ESC}${placement.row + 1};${placement.col + 1}H${placement.command}`);
  }
  const frame = parts.join("");
  return { frame, changed: frame.length > 0 };
}

export interface TerminalInput {
  readonly isTTY?: boolean;
  setRawMode(mode: boolean): unknown;
  resume(): unknown;
  pause(): unknown;
  on(event: "data", listener: (chunk: Buffer | string) => void): unknown;
  off(event: "data", listener: (chunk: Buffer | string) => void): unknown;
}

export interface TerminalOutput {
  readonly isTTY?: boolean;
  readonly columns?: number;
  readonly rows?: number;
  write(text: string): unknown;
  on(event: "resize", listener: () => void): unknown;
  off(event: "resize", listener: () => void): unknown;
}

export interface TerminalIO {
  readonly stdin?: TerminalInput;
  readonly stdout?: TerminalOutput;
}

/** Drive the App on a real TTY: raw input, resize handling, alternate screen. */
export function runTerminal(app: App, io: TerminalIO = {}): Promise<void> {
  const stdin = (io.stdin ?? process.stdin) as unknown as TerminalInput;
  const stdout = (io.stdout ?? process.stdout) as unknown as TerminalOutput;
  if (stdin.isTTY !== true || stdout.isTTY !== true) {
    return Promise.reject(new Error("scrynet requires an interactive TTY"));
  }
  let { cols, rows } = terminalSize(stdout.columns, stdout.rows);
  app.resize(cols, rows);
  const tmux = (process.env.TMUX ?? "").length > 0;
  const clearImages =
    app.protocol === "kitty"
      ? tmux
        ? wrapTmuxPassthrough(deleteAllKittyPlacements())
        : deleteAllKittyPlacements()
      : "";
  const deleteImages =
    app.protocol === "kitty"
      ? tmux
        ? wrapTmuxPassthrough(deleteAllKittyImages())
        : deleteAllKittyImages()
      : "";
  stdin.setRawMode(true);
  stdin.resume();
  const kittyKeyboard = supportsKittyKeyboard(process.env);
  stdout.write(
    `\x1b]2;ScryNet — Browse beyond the pixels.\x07\x1b[?1049h\x1b[?25l\x1b[?1003h\x1b[?1006h\x1b[?2004h${
      kittyKeyboard ? "\x1b[>9u" : ""
    }\x1b[2J`,
  );

  return new Promise<void>((resolve) => {
    let done = false;
    let painting = false;
    let lastFrame = "";
    let previousRows: readonly ScreenRow[] = [];

    const finish = () => {
      if (done) {
        return;
      }
      done = true;
      stdout.write(
        `${deleteImages}\x1b]2;\x07\x1b[?2004l${kittyKeyboard ? "\x1b[<u" : ""}\x1b[?1006l\x1b[?1003l\x1b[?25h\x1b[?1049l`,
      );
      stdin.setRawMode(false);
      stdin.pause();
      stdin.off("data", onData);
      stdout.off("resize", onResize);
      clearInterval(spinnerTimer);
      clearInterval(marqueeTimer);
      resolve();
    };

    const paint = () => {
      if (done) {
        return;
      }
      const uploads = app.drainImageUploads();
      const rows = app.render();
      const composed = composeDifferentialFrame({
        rows,
        previousRows,
        width: cols,
        protocol: app.protocol,
        tmux,
      });
      if (uploads.length === 0 && !composed.changed) {
        return;
      }
      previousRows = rows;
      const candidate = syncFrame(`${uploads}${composed.frame}`);
      const { frame, changed } = nextFrame(lastFrame, candidate);
      if (!changed) {
        return;
      }
      lastFrame = frame;
      stdout.write(frame);
    };

    const paintWithImages = async () => {
      if (painting || done) {
        return;
      }
      painting = true;
      try {
        await app.loadVisibleImages();
        paint();
      } finally {
        painting = false;
      }
    };

    const onData = (chunk: Buffer | string) => {
      app.handleKeys(typeof chunk === "string" ? chunk : chunk.toString("utf8"));
      queueMicrotask(() => {
        paint();
      });
      void app.settle().then(() => {
        if (app.quit) {
          finish();
          return;
        }
        paint();
        void paintWithImages();
      });
    };

    let wasLoading = false;
    const spinnerTimer = setInterval(() => {
      const nowLoading = app.loading;
      if (nowLoading && !app.reducedMotion) {
        app.tickSpinner();
      }
      if (nowLoading || wasLoading) {
        paint();
      }
      wasLoading = nowLoading;
    }, 90);

    const marqueeTimer = setInterval(() => {
      if (!app.reducedMotion && app.tickMarquee(50)) {
        paint();
      }
    }, 50);

    const onResize = () => {
      ({ cols, rows } = terminalSize(stdout.columns, stdout.rows));
      app.resize(cols, rows);
      if (clearImages.length > 0) {
        stdout.write(clearImages);
      }
      lastFrame = "";
      previousRows = [];
      paint();
    };

    stdin.on("data", onData);
    stdout.on("resize", onResize);
    paint();
    void paintWithImages();
  });
}
