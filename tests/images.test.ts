import { deflateSync } from "node:zlib";
import { encode as encodeJpeg } from "jpeg-js";
import { describe, expect, it } from "vitest";
import {
  cropImageRect,
  decodePng,
  encodeKitty,
  encodeSixel,
  fitImageToCells,
  imageEscape,
  kittyImageData,
  kittyPlacement,
  measureImage,
  placeholderFor,
  wrapTmuxPassthrough,
} from "../src/render/images.js";

const PNG_1X1_B64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

function tinyPng(): Uint8Array {
  return new Uint8Array(Buffer.from(PNG_1X1_B64, "base64"));
}

function tinyJpeg(): Uint8Array {
  const width = 4;
  const height = 4;
  const data = new Uint8Array(width * height * 4);
  for (let i = 0; i < width * height; i += 1) {
    data[i * 4] = 200;
    data[i * 4 + 1] = 30;
    data[i * 4 + 2] = 30;
    data[i * 4 + 3] = 255;
  }
  return new Uint8Array(encodeJpeg({ data, width, height }, 80).data);
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc = (CRC_TABLE[(crc ^ byte) & 0xff] ?? 0) ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length);
  for (let i = 0; i < 4; i += 1) {
    out[4 + i] = type.charCodeAt(i);
  }
  out.set(data, 8);
  view.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)));
  return out;
}

function palettePng(): Uint8Array {
  const ihdr = new Uint8Array([
    0,
    0,
    0,
    2, // width 2
    0,
    0,
    0,
    1, // height 1
    8, // bit depth
    3, // palette
    0,
    0,
    0,
  ]);
  const plte = new Uint8Array([255, 0, 0, 0, 255, 0]);
  const idat = deflateSync(Buffer.from([0, 0, 1]));
  const parts = [
    new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk("IHDR", ihdr),
    pngChunk("PLTE", plte),
    pngChunk("IDAT", new Uint8Array(idat)),
    pngChunk("IEND", new Uint8Array()),
  ];
  const total = parts.reduce((sum, part) => sum + part.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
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
      "[image: A photo]",
    );
    expect(placeholderFor({ index: 1, alt: "", url: "https://ex.com/p.png" })).toBe("[image]");
  });

  it("builds a kitty graphics escape with quiet mode, cursor hold and base64 PNG payload", () => {
    const esc = imageEscape("kitty", tinyPng(), 20, 4);
    expect(esc).toBe(`\x1b_Ga=T,f=100,q=2,C=1,c=20,r=4;${PNG_1X1_B64}\x1b\\`);
  });

  it("converts JPEG to PNG payload for kitty terminals", () => {
    const esc = imageEscape("kitty", tinyJpeg(), 8, 2);
    expect(esc).not.toBeNull();
    expect(esc?.startsWith("\x1b_Ga=T,f=100,q=2,C=1,c=8,r=2;")).toBe(true);
    const payload = esc?.split(";")[1]?.split("\x1b\\")[0] ?? "";
    const decoded = Buffer.from(payload, "base64");
    expect(Array.from(decoded.subarray(0, 4))).toEqual([0x89, 0x50, 0x4e, 0x47]);
  });

  it("passes JPEG bytes through untouched for iTerm2", () => {
    const jpegBytes = tinyJpeg();
    const esc = imageEscape("iterm", jpegBytes, 8, 2);
    expect(esc).toContain(Buffer.from(jpegBytes).toString("base64"));
  });

  it("renders JPEG through sixel after decoding", () => {
    const esc = imageEscape("sixel", tinyJpeg(), 4, 2);
    expect(esc?.startsWith("\x1bPq")).toBe(true);
  });

  it("decodes indexed palette PNGs", () => {
    const decoded = decodePng(palettePng());
    expect(decoded.width).toBe(2);
    expect(decoded.height).toBe(1);
    expect(Array.from(decoded.rgba)).toEqual([255, 0, 0, 255, 0, 255, 0, 255]);
  });

  it("wraps escapes for tmux passthrough by doubling ESC", () => {
    expect(wrapTmuxPassthrough("\x1b_Gx\x1b\\")).toBe("\x1bPtmux;\x1b\x1b_Gx\x1b\x1b\\\x1b\\");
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

describe("image aspect fitting", () => {
  it("fits a square image into 8 rows at the matching column count", () => {
    expect(fitImageToCells(400, 400, 100, 8)).toEqual({ cols: 16, rows: 8 });
  });

  it("keeps a wide image at full rows and fewer columns", () => {
    expect(fitImageToCells(1600, 400, 80, 8)).toEqual({ cols: 64, rows: 8 });
  });

  it("limits very wide images to max columns with one row minimum", () => {
    expect(fitImageToCells(16000, 100, 80, 8)).toEqual({ cols: 80, rows: 1 });
  });

  it("fits a tall image into 8 rows and narrow columns", () => {
    expect(fitImageToCells(100, 400, 80, 8)).toEqual({ cols: 4, rows: 8 });
  });

  it("measures PNG and JPEG dimensions", () => {
    expect(measureImage(tinyPng())).toEqual({ width: 1, height: 1 });
    expect(measureImage(tinyJpeg())).toEqual({ width: 4, height: 4 });
  });

  it("throws for unsupported formats", () => {
    expect(() => measureImage(new Uint8Array([1, 2, 3]))).toThrow(/Unsupported image/);
  });
});

describe("Kitty image protocol helpers", () => {
  it("chunks large payloads with continuation frames and carries an image id", () => {
    const base64 = "A".repeat(9000);
    const encoded = encodeKitty(base64, { columns: 20, rows: 4, imageId: 42, moveCursor: false });
    expect(encoded.startsWith("\x1b_Ga=T,f=100,q=2,C=1,c=20,r=4,i=42,m=1;")).toBe(true);
    const chunks = encoded
      .split("\x1b\\")
      .filter((chunk) => chunk.length > 0)
      .map((chunk) => chunk.slice(chunk.indexOf(";") + 1));
    expect(chunks).toHaveLength(3);
    expect(encoded).toContain("\x1b_Gm=1;");
    expect(encoded).toContain("\x1b_Gm=0;");
    expect(chunks.join("")).toBe(base64);
  });

  it("encodes transmit-only uploads without placement or cursor controls", () => {
    const encoded = encodeKitty("AAAA", { imageId: 7, transmitOnly: true });
    expect(encoded).toBe("\x1b_Ga=t,f=100,q=2,i=7;AAAA\x1b\\");
    expect(encoded).not.toContain("a=T");
    expect(encoded).not.toContain("a=p");
    expect(encoded).not.toContain("c=");
  });

  it("builds placement-only commands with optional source crop controls", () => {
    expect(kittyPlacement({ imageId: 42, columns: 20, rows: 4 })).toBe(
      "\x1b_Ga=p,q=2,C=1,i=42,c=20,r=4\x1b\\",
    );
    const cropped = kittyPlacement({
      imageId: 42,
      columns: 20,
      rows: 6,
      crop: { sourceY: 10, sourceHeight: 30 },
    });
    expect(cropped).toContain("a=p");
    expect(cropped).toContain("i=42");
    expect(cropped).toContain("c=20");
    expect(cropped).toContain("r=6");
    expect(cropped).toContain("y=10");
    expect(cropped).toContain("h=30");
    expect(cropped).not.toContain(";");
  });

  it("computes source crop rectangles for partially visible rows", () => {
    expect(cropImageRect(40, 40, 8, 0, 8)).toBeNull();
    expect(cropImageRect(40, 40, 8, 2, 6)).toEqual({
      sourceY: 10,
      sourceHeight: 30,
      rows: 6,
    });
    expect(cropImageRect(40, 40, 8, 6, 2)).toEqual({
      sourceY: 30,
      sourceHeight: 10,
      rows: 2,
    });
  });

  it("converts image bytes to PNG base64 for Kitty", () => {
    expect(kittyImageData(tinyPng())).toBe(PNG_1X1_B64);
    const jpeg = kittyImageData(tinyJpeg());
    expect(jpeg).not.toBeNull();
    expect(Array.from(Buffer.from(jpeg ?? "", "base64").subarray(0, 4))).toEqual([
      0x89, 0x50, 0x4e, 0x47,
    ]);
    expect(kittyImageData(new Uint8Array([1, 2, 3]))).toBeNull();
  });
});
