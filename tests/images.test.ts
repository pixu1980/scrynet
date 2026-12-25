import { describe, expect, it } from "vitest";
import { decodePng, encodeSixel, imageEscape, placeholderFor } from "../src/render/images.js";

const PNG_1X1_B64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

function tinyPng(): Uint8Array {
  return new Uint8Array(Buffer.from(PNG_1X1_B64, "base64"));
}

describe("image protocol detection", () => {
  it("detects kitty from KITTY_WINDOW_ID or TERM", async () => {
    const { detectImageProtocol } = await import("../src/render/images.js");
    expect(detectImageProtocol({ KITTY_WINDOW_ID: "1" }, true)).toBe("kitty");
    expect(detectImageProtocol({ TERM: "xterm-kitty" }, true)).toBe("kitty");
    expect(detectImageProtocol({ TERM_PROGRAM: "ghostty" }, true)).toBe("kitty");
    expect(detectImageProtocol({ TERM_PROGRAM: "WezTerm" }, true)).toBe("kitty");
  });

  it("detects iTerm2", async () => {
    const { detectImageProtocol } = await import("../src/render/images.js");
    expect(detectImageProtocol({ TERM_PROGRAM: "iTerm.app" }, true)).toBe("iterm");
  });

  it("detects sixel terminals", async () => {
    const { detectImageProtocol } = await import("../src/render/images.js");
    expect(detectImageProtocol({ TERM: "xterm-sixel" }, true)).toBe("sixel");
    expect(detectImageProtocol({ TERM: "foot" }, true)).toBe("sixel");
    expect(detectImageProtocol({ TERM_PROGRAM: "mlterm" }, true)).toBe("sixel");
  });

  it("returns none without a TTY or with unknown terminals", async () => {
    const { detectImageProtocol } = await import("../src/render/images.js");
    expect(detectImageProtocol({ KITTY_WINDOW_ID: "1" }, false)).toBe("none");
    expect(detectImageProtocol({ TERM: "xterm-256color" }, true)).toBe("none");
  });
});

describe("image rendering", () => {
  it("builds an alt-text placeholder with the URL", () => {
    expect(placeholderFor({ index: 2, alt: "A photo", url: "https://ex.com/p.png" })).toBe(
      "[img 2: A photo] https://ex.com/p.png",
    );
    expect(placeholderFor({ index: 1, alt: "", url: "https://ex.com/p.png" })).toBe(
      "[img 1] https://ex.com/p.png",
    );
  });

  it("builds a kitty graphics escape with base64 payload and cell size", () => {
    const esc = imageEscape("kitty", tinyPng(), 20, 4);
    expect(esc).toBe(`\x1b_Ga=T,f=100,c=20,r=4;${PNG_1X1_B64}\x1b\\`);
  });

  it("builds an iTerm2 inline-image escape", () => {
    const esc = imageEscape("iterm", tinyPng(), 20, 4);
    expect(esc).not.toBeNull();
    expect(esc?.startsWith("\x1b]1337;File=inline=1;")).toBe(true);
    expect(esc).toContain(PNG_1X1_B64);
    expect(esc?.endsWith("\x07")).toBe(true);
  });

  it("returns null for protocol none", () => {
    expect(imageEscape("none", tinyPng(), 20, 4)).toBeNull();
  });

  it("decodes a PNG into RGBA pixels", () => {
    const decoded = decodePng(tinyPng());
    expect(decoded.width).toBe(1);
    expect(decoded.height).toBe(1);
    expect(decoded.rgba.length).toBe(4);
  });

  it("encodes pixels as a sixel escape", () => {
    const rgba = new Uint8Array([255, 0, 0, 255, 0, 255, 0, 255]);
    const esc = encodeSixel(rgba, 2, 1);
    expect(esc.startsWith("\x1bPq")).toBe(true);
    expect(esc.endsWith("\x1b\\")).toBe(true);
    expect(esc).toContain("#");
    expect(esc).toMatch(/[?-~]/);
  });

  it("returns a sixel escape through imageEscape for sixel terminals", () => {
    const esc = imageEscape("sixel", tinyPng(), 2, 1);
    expect(esc?.startsWith("\x1bPq")).toBe(true);
  });

  it("returns null for invalid image bytes instead of throwing", () => {
    expect(imageEscape("sixel", new Uint8Array([1, 2, 3]), 2, 1)).toBeNull();
    expect(imageEscape("kitty", new Uint8Array([]), 2, 1)).toBeNull();
  });
});
