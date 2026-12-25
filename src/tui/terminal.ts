import { wrapTmuxPassthrough } from "../render/images.js";
import type { App, ScreenRow } from "./app.js";

const ESC = "\x1b[";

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
export function frameString(rows: readonly ScreenRow[], width: number, clearImages = ""): string {
  let out = `${ESC}H${clearImages}`;
  rows.forEach((row, index) => {
    out += `${ESC}${index + 1};1H${ESC}2K`;
    if (row.image !== null) {
      return;
    }
    if (row.text.includes("\x1b[")) {
      out += row.text;
      return;
    }
    out += row.text.length > width ? row.text.slice(0, width) : row.text;
  });
  // Paint images after every text row so line clears and later rows cannot wipe them.
  rows.forEach((row, index) => {
    if (row.image !== null) {
      out += `${ESC}${index + 1};${row.col ?? 1}H${row.image}`;
    }
  });
  return out;
}

/** Drive the App on a real TTY: raw input, resize handling, alternate screen. */
export function runTerminal(app: App): Promise<void> {
  const { stdin, stdout } = process;
  if (stdin.isTTY !== true || stdout.isTTY !== true) {
    return Promise.reject(new Error("tweb requires an interactive TTY"));
  }
  let { cols, rows } = terminalSize(stdout.columns, stdout.rows);
  app.resize(cols, rows);
  const tmux = (process.env.TMUX ?? "").length > 0;
  const kittyClear = "\x1b_Ga=d,d=a,q=2\x1b\\";
  const clearImages =
    app.protocol === "kitty" ? (tmux ? wrapTmuxPassthrough(kittyClear) : kittyClear) : "";
  stdin.setRawMode(true);
  stdin.resume();
  stdout.write(`\x1b[?1049h\x1b[?25l\x1b[?1002h\x1b[?1006h\x1b[2J`);

  return new Promise<void>((resolve) => {
    let done = false;
    let painting = false;

    const finish = () => {
      if (done) {
        return;
      }
      done = true;
      stdout.write("\x1b[?1006l\x1b[?1002l\x1b[?25h\x1b[?1049l");
      stdin.setRawMode(false);
      stdin.pause();
      stdin.off("data", onData);
      stdout.off("resize", onResize);
      resolve();
    };

    const paint = () => {
      if (done) {
        return;
      }
      stdout.write(frameString(app.render(), cols, clearImages));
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
      void app.settle().then(() => {
        if (app.quit) {
          finish();
          return;
        }
        paint();
        void paintWithImages();
      });
    };

    const onResize = () => {
      ({ cols, rows } = terminalSize(stdout.columns, stdout.rows));
      app.resize(cols, rows);
      paint();
    };

    stdin.on("data", onData);
    stdout.on("resize", onResize);
    paint();
    void paintWithImages();
  });
}
