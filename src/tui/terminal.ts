import {
  deleteAllKittyImages,
  deleteAllKittyPlacements,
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

/** Drive the App on a real TTY: raw input, resize handling, alternate screen. */
export function runTerminal(app: App): Promise<void> {
  const { stdin, stdout } = process;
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
    let lastImageSig = "";
    let imagesOnScreen = false;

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
      const rows = app.render();
      const decision = imagePaintDecision(rows, lastImageSig, imagesOnScreen);
      if (decision.drawImages) {
        lastImageSig = decision.signature;
      }
      imagesOnScreen = rows.some((row) => row.image !== null);
      const candidate = syncFrame(
        frameString(rows, cols, decision.clear ? clearImages : "", decision.drawImages),
      );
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
      lastFrame = "";
      lastImageSig = "";
      paint();
    };

    stdin.on("data", onData);
    stdout.on("resize", onResize);
    paint();
    void paintWithImages();
  });
}
