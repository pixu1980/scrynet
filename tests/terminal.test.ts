import { describe, expect, it } from "vitest";
import {
  composeDifferentialFrame,
  frameString,
  imagePaintDecision,
  imageSignature,
  nextFrame,
  supportsKittyKeyboard,
  syncFrame,
  terminalSize,
} from "../src/tui/terminal.js";

describe("frameString", () => {
  it("moves the cursor to each row and clears it", () => {
    const frame = frameString(
      [
        { text: "hello", image: null },
        { text: "world", image: null },
      ],
      10,
    );
    expect(frame).toContain("\x1b[1;1H");
    expect(frame).toContain("\x1b[2;1H");
    expect(frame).toContain("\x1b[2K");
    expect(frame).toContain("hello");
    expect(frame).toContain("world");
  });

  it("emits the image escape instead of the placeholder text on image rows", () => {
    const frame = frameString([{ text: "[img 1]", image: "\x1b_Ga=T;abc\x1b\\" }], 10);
    expect(frame).toContain("\x1b_Ga=T;abc\x1b\\");
    expect(frame).not.toContain("[img 1]");
  });

  it("positions image escapes at the requested column", () => {
    const frame = frameString([{ text: "", image: "\x1b_Gimg\x1b\\", col: 5 }], 10);
    expect(frame).toContain("\x1b[1;5H\x1b_Gimg");
  });

  it("emits the clear-images command before every frame when provided", () => {
    const frame = frameString([{ text: "hello", image: null }], 10, "\x1b_Ga=d,d=a,q=2\x1b\\");
    expect(frame.startsWith("\x1b[H\x1b_Ga=d,d=a,q=2\x1b\\")).toBe(true);
  });

  it("paints text rows first and image rows after them", () => {
    const frame = frameString(
      [
        { text: "before", image: null },
        { text: "[img]", image: "\x1b_Gimg\x1b\\" },
        { text: "after", image: null },
      ],
      20,
    );
    expect(frame.indexOf("\x1b_Gimg")).toBeGreaterThan(frame.indexOf("after"));
  });

  it("keeps highlight escape sequences intact and truncates plain rows", () => {
    const frame = frameString(
      [
        { text: "1234567890", image: null },
        { text: "\x1b[7mcontent\x1b[27m", image: null },
      ],
      5,
    );
    expect(frame).toContain("12345");
    expect(frame).not.toContain("123456");
    expect(frame).toContain("\x1b[7mcontent\x1b[27m");
  });
});

describe("frameString image overlay", () => {
  it("draws side text together with an overlaid image row", () => {
    const frame = frameString(
      [
        { text: "hello", image: null },
        {
          text: "  side text",
          image: "\x1b_Ga=p,q=2,C=1,i=1,c=4,r=2\x1b\\",
          col: 3,
          overlay: true,
        },
      ],
      20,
    );
    expect(frame).toContain("side text");
    expect(frame).toContain("\x1b_Ga=p,q=2,C=1,i=1,c=4,r=2\x1b\\");
    expect(frame.indexOf("side text")).toBeLessThan(frame.indexOf("\x1b_Ga=p"));
  });
});

describe("terminalSize", () => {
  it("falls back to 80x24 when the TTY reports zero or nothing", () => {
    expect(terminalSize(undefined, undefined)).toEqual({ cols: 80, rows: 24 });
    expect(terminalSize(0, 0)).toEqual({ cols: 80, rows: 24 });
    expect(terminalSize(100, 30)).toEqual({ cols: 100, rows: 30 });
  });
});

describe("terminal protocol helpers", () => {
  it("wraps frames in synchronized updates", () => {
    expect(syncFrame("FRAME")).toBe("\x1b[?2026hFRAME\x1b[?2026l");
  });

  it("enables the kitty keyboard protocol only on supporting terminals", () => {
    expect(supportsKittyKeyboard({ TERM_PROGRAM: "ghostty" })).toBe(true);
    expect(supportsKittyKeyboard({ KITTY_WINDOW_ID: "1" })).toBe(true);
    expect(supportsKittyKeyboard({ TERM: "xterm-kitty" })).toBe(true);
    expect(supportsKittyKeyboard({ TERM_PROGRAM: "WezTerm" })).toBe(true);
    expect(supportsKittyKeyboard({ TERM: "xterm-256color" })).toBe(false);
  });
});

describe("nextFrame", () => {
  it("skips identical repaints and accepts changed ones", () => {
    expect(nextFrame("A", "A")).toEqual({ frame: "A", changed: false });
    expect(nextFrame("A", "B")).toEqual({ frame: "B", changed: true });
  });
});

describe("frameString image persistence", () => {
  it("skips image rows and escapes when drawImages is false", () => {
    const rows = [
      { text: "hello", image: null },
      { text: "", image: "\x1b_Gimg\x1b\\" },
    ];
    const frame = frameString(rows, 10, "", false);
    expect(frame).toContain("hello");
    expect(frame).not.toContain("\x1b_Gimg");
    expect(frame).not.toContain("\x1b[2;1H");
  });

  it("signs only image rows with their position and payload", () => {
    const a = [
      { text: "a", image: null },
      { text: "", image: "\x1b_Gimg\x1b\\", col: 3 },
    ];
    expect(imageSignature(a)).toBe("1:3:\x1b_Gimg\x1b\\");
    expect(imageSignature([{ text: "a", image: null }])).toBe("");
    expect(imageSignature(a)).not.toBe(imageSignature([{ text: "a", image: null }]));
  });
});

describe("imagePaintDecision", () => {
  const withImage = [{ text: "", image: "\x1b_Gimg\x1b\\", col: 3 }];
  const noImage = [{ text: "plain", image: null }];

  it("clears old images when the next page has none", () => {
    const decision = imagePaintDecision(noImage, imageSignature(withImage), true);
    expect(decision).toEqual({ signature: "", drawImages: true, clear: true });
  });

  it("keeps persistent images when the signature is unchanged", () => {
    const decision = imagePaintDecision(withImage, imageSignature(withImage), true);
    expect(decision.drawImages).toBe(false);
    expect(decision.clear).toBe(false);
  });

  it("does not clear when there were never any images on screen", () => {
    const decision = imagePaintDecision(noImage, "", false);
    expect(decision).toEqual({ signature: "", drawImages: false, clear: false });
  });

  it("draws new images without clearing when old screen was empty", () => {
    const decision = imagePaintDecision(withImage, "", false);
    expect(decision.drawImages).toBe(true);
    expect(decision.clear).toBe(true);
  });
});

describe("composeDifferentialFrame", () => {
  const placement = (id: number, rows: number, crop = "") =>
    `\x1b_Ga=p,q=2,C=1,i=${id},c=16,r=${rows}${crop}\x1b\\`;
  const page = (
    overrides: {
      readonly text?: string;
      readonly image?: string | null;
      readonly bar?: string;
      readonly overlay?: boolean;
    } = {},
  ) => ({
    text: overrides.text ?? "line",
    image: overrides.image ?? null,
    ...(overrides.bar === undefined ? {} : { bar: overrides.bar }),
    ...(overrides.overlay === undefined ? {} : { overlay: overrides.overlay }),
  });

  it("keeps unchanged placements untouched when an unrelated row changes", () => {
    const previous = [
      page({ text: "status" }),
      page({ image: placement(1, 4) }),
      page({ text: "footer" }),
    ];
    const rows = [
      page({ text: "status changed" }),
      page({ image: placement(1, 4) }),
      page({ text: "footer" }),
    ];
    const result = composeDifferentialFrame({
      rows,
      previousRows: previous,
      width: 40,
      protocol: "kitty",
    });
    expect(result.changed).toBe(true);
    expect(result.frame).toContain("status changed");
    expect(result.frame).not.toContain("a=p");
    expect(result.frame).not.toContain("a=d,d=");
  });

  it("updates only the changed placement and crop on scroll", () => {
    const previous = [
      page({ text: "top" }),
      page({ text: "", image: placement(1, 6, ",y=0,h=48"), overlay: true }),
      page({ text: "", image: placement(2, 4), overlay: true }),
    ];
    const rows = [
      page({ text: "scrolled" }),
      page({ text: "", overlay: true }),
      page({ text: "", image: placement(1, 6, ",y=16,h=48"), overlay: true }),
    ];
    const result = composeDifferentialFrame({
      rows,
      previousRows: previous,
      width: 40,
      protocol: "kitty",
    });
    expect(result.frame).toContain("a=d,d=c");
    expect(result.frame).not.toContain("a=d,d=a");
    expect(result.frame).not.toContain("a=t");
    expect(result.frame).not.toContain("a=T");
    expect(result.frame).toContain("i=1,c=16,r=6,y=16,h=48");
    expect(result.frame).not.toContain("i=2");
  });

  it("writes only the scrollbar when an image and its text stay unchanged", () => {
    const previous = [page({ image: placement(1, 4), bar: "a" })];
    const rows = [page({ image: placement(1, 4), bar: "b" })];
    const result = composeDifferentialFrame({
      rows,
      previousRows: previous,
      width: 20,
      protocol: "kitty",
    });
    expect(result.frame).toBe("\x1b[1;20Hb");
  });

  it("emits no frame when nothing changed", () => {
    const rows = [page({ text: "same" }), page({ image: placement(1, 4) })];
    expect(
      composeDifferentialFrame({ rows, previousRows: rows, width: 20, protocol: "kitty" }),
    ).toEqual({ frame: "", changed: false });
  });
});

describe("frameString scrollbar bar", () => {
  it("emits bar glyphs at the last column, even for untouched image rows", () => {
    const frame = frameString([{ text: "hi", image: null, bar: "\x1b[1m┃\x1b[22m" }], 10);
    expect(frame).toContain("\x1b[1;10H\x1b[1m┃\x1b[22m");
    const skipped = frameString([{ text: "", image: "\x1b_Gimg\x1b\\", bar: "┃" }], 10, "", false);
    expect(skipped).toContain("\x1b[1;10H┃");
    expect(skipped).not.toContain("\x1b_Gimg");
  });
});
