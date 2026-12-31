import { deflateSync, inflateSync } from "node:zlib";
import { decode as decodeJpeg } from "jpeg-js";

export type ImageProtocol = "kitty" | "sixel" | "iterm" | "none";

/** Pick the best inline image protocol the terminal advertises. */
export function detectImageProtocol(env: NodeJS.ProcessEnv, isTTY: boolean): ImageProtocol {
  if (!isTTY) {
    return "none";
  }
  const term = (env.TERM ?? "").toLowerCase();
  const program = (env.TERM_PROGRAM ?? "").toLowerCase();
  if (
    (env.KITTY_WINDOW_ID ?? "").length > 0 ||
    term.includes("kitty") ||
    program === "ghostty" ||
    program === "wezterm"
  ) {
    return "kitty";
  }
  if (program === "iterm.app") {
    return "iterm";
  }
  if (term.includes("sixel") || term.startsWith("foot") || program === "mlterm") {
    return "sixel";
  }
  return "none";
}

/** Alt-text placeholder shown when inline images are unavailable. */
export function placeholderFor(image: { index: number; alt: string; url: string }): string {
  return image.alt.length > 0 ? `[image: ${image.alt}]` : "[image]";
}

/** Wrap an escape sequence for tmux passthrough by doubling every ESC. */
export function wrapTmuxPassthrough(sequence: string): string {
  return `\x1bPtmux;${sequence.replaceAll("\x1b", "\x1b\x1b")}\x1b\\`;
}

function uint32(bytes: Uint8Array, offset: number): number {
  return (
    ((bytes[offset] ?? 0) << 24) |
    ((bytes[offset + 1] ?? 0) << 16) |
    ((bytes[offset + 2] ?? 0) << 8) |
    (bytes[offset + 3] ?? 0)
  );
}

function paeth(a: number, b: number, c: number): number {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) {
    return a;
  }
  return pb <= pc ? b : c;
}

export interface DecodedImage {
  readonly width: number;
  readonly height: number;
  readonly rgba: Uint8Array;
}

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

function isPng(bytes: Uint8Array): boolean {
  return bytes.length >= 8 && PNG_SIGNATURE.every((value, index) => bytes[index] === value);
}

function isJpeg(bytes: Uint8Array): boolean {
  return bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
}

/** Decode a non-interlaced 8-bit PNG (RGB, RGBA or indexed palette) into RGBA pixels. */
export function decodePng(bytes: Uint8Array): DecodedImage {
  if (!isPng(bytes)) {
    throw new Error("Not a PNG");
  }
  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = 0;
  let interlace = 0;
  let palette: Uint8Array | null = null;
  let transparency: Uint8Array | null = null;
  const idat: Uint8Array[] = [];
  let offset = 8;
  while (offset + 8 <= bytes.length) {
    const length = uint32(bytes, offset);
    const type = String.fromCharCode(
      bytes[offset + 4] ?? 0,
      bytes[offset + 5] ?? 0,
      bytes[offset + 6] ?? 0,
      bytes[offset + 7] ?? 0,
    );
    const start = offset + 8;
    const end = start + length;
    if (end > bytes.length) {
      throw new Error("Truncated PNG chunk");
    }
    if (type === "IHDR") {
      width = uint32(bytes, start);
      height = uint32(bytes, start + 4);
      bitDepth = bytes[start + 8] ?? 0;
      colorType = bytes[start + 9] ?? 0;
      interlace = bytes[start + 12] ?? 0;
    } else if (type === "PLTE") {
      palette = bytes.subarray(start, end);
    } else if (type === "tRNS") {
      transparency = bytes.subarray(start, end);
    } else if (type === "IDAT") {
      idat.push(bytes.subarray(start, end));
    } else if (type === "IEND") {
      break;
    }
    offset = end + 4;
  }
  if (bitDepth !== 8 || interlace !== 0 || ![2, 3, 6].includes(colorType)) {
    throw new Error("Unsupported PNG format");
  }
  if (width <= 0 || height <= 0 || idat.length === 0) {
    throw new Error("Incomplete PNG");
  }
  if (colorType === 3 && (palette === null || palette.length < 3)) {
    throw new Error("PNG palette missing");
  }
  const channels = colorType === 6 ? 4 : colorType === 2 ? 3 : 1;
  const stride = width * channels;
  const raw = inflateSync(Buffer.concat(idat.map((chunk) => Buffer.from(chunk))));
  if (raw.length < height * (stride + 1)) {
    throw new Error("Truncated PNG data");
  }
  const pixels = new Uint8Array(height * stride);
  for (let y = 0; y < height; y += 1) {
    const filter = raw[y * (stride + 1)] ?? 0;
    const rowStart = y * (stride + 1) + 1;
    for (let x = 0; x < stride; x += 1) {
      const value = raw[rowStart + x] ?? 0;
      const left = x >= channels ? (pixels[y * stride + x - channels] ?? 0) : 0;
      const up = y > 0 ? (pixels[(y - 1) * stride + x] ?? 0) : 0;
      const upLeft = y > 0 && x >= channels ? (pixels[(y - 1) * stride + x - channels] ?? 0) : 0;
      let out = value;
      if (filter === 1) {
        out = value + left;
      } else if (filter === 2) {
        out = value + up;
      } else if (filter === 3) {
        out = value + ((left + up) >> 1);
      } else if (filter === 4) {
        out = value + paeth(left, up, upLeft);
      }
      pixels[y * stride + x] = out & 0xff;
    }
  }
  const rgba = new Uint8Array(width * height * 4);
  for (let i = 0; i < width * height; i += 1) {
    if (colorType === 3) {
      const index = pixels[i] ?? 0;
      const paletteBytes = palette ?? new Uint8Array();
      const r = paletteBytes[index * 3];
      const g = paletteBytes[index * 3 + 1];
      const b = paletteBytes[index * 3 + 2];
      if (r === undefined || g === undefined || b === undefined) {
        throw new Error("PNG palette index out of range");
      }
      rgba[i * 4] = r;
      rgba[i * 4 + 1] = g;
      rgba[i * 4 + 2] = b;
      rgba[i * 4 + 3] = transparency?.[index] ?? 255;
    } else {
      rgba[i * 4] = pixels[i * channels] ?? 0;
      rgba[i * 4 + 1] = pixels[i * channels + 1] ?? 0;
      rgba[i * 4 + 2] = pixels[i * channels + 2] ?? 0;
      rgba[i * 4 + 3] = channels === 4 ? (pixels[i * channels + 3] ?? 255) : 255;
    }
  }
  return { width, height, rgba };
}

/** Decode PNG or JPEG bytes into RGBA pixels. */
export function decodeImage(bytes: Uint8Array): DecodedImage {
  if (isPng(bytes)) {
    return decodePng(bytes);
  }
  if (isJpeg(bytes)) {
    const decoded = decodeJpeg(bytes, {
      useTArray: true,
      formatAsRGBA: true,
      maxMemoryUsageInMB: 256,
    });
    return {
      width: decoded.width,
      height: decoded.height,
      rgba: new Uint8Array(decoded.data),
    };
  }
  throw new Error("Unsupported image format");
}

/** Cell height is roughly twice the cell width in common terminal fonts. */
const CELL_ASPECT = 2;

export interface ImageSize {
  readonly width: number;
  readonly height: number;
}

/** Read the pixel dimensions of a PNG or JPEG image. */
export function measureImage(bytes: Uint8Array): ImageSize {
  const decoded = decodeImage(bytes);
  return { width: decoded.width, height: decoded.height };
}

/**
 * Fit an image into a cell box (maxCols x maxRows) preserving its aspect
 * ratio under the cell aspect assumption (height ≈ 2 × width).
 */
export function fitImageToCells(
  width: number,
  height: number,
  maxCols: number,
  maxRows: number,
): { cols: number; rows: number } {
  const safeCols = Math.max(1, Math.floor(maxCols));
  const safeRows = Math.max(1, Math.floor(maxRows));
  if (width <= 0 || height <= 0) {
    return { cols: safeCols, rows: safeRows };
  }
  const colsAtMaxRows = (safeRows * CELL_ASPECT * width) / height;
  if (colsAtMaxRows <= safeCols) {
    return { cols: Math.max(1, Math.round(colsAtMaxRows)), rows: safeRows };
  }
  const rowsAtMaxCols = (safeCols * height) / (CELL_ASPECT * width);
  return { cols: safeCols, rows: Math.max(1, Math.round(rowsAtMaxCols)) };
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

/** Encode RGBA pixels as an 8-bit RGBA PNG (stored with filter 0). */
export function encodePng(rgba: Uint8Array, width: number, height: number): Uint8Array {
  const ihdr = new Uint8Array(13);
  const ihdrView = new DataView(ihdr.buffer);
  ihdrView.setUint32(0, width);
  ihdrView.setUint32(4, height);
  ihdr[8] = 8;
  ihdr[9] = 6;
  const stride = width * 4;
  const raw = new Uint8Array(height * (stride + 1));
  for (let y = 0; y < height; y += 1) {
    raw[y * (stride + 1)] = 0;
    raw.set(rgba.subarray(y * stride, (y + 1) * stride), y * (stride + 1) + 1);
  }
  const idat = new Uint8Array(deflateSync(Buffer.from(raw)));
  const parts = [
    new Uint8Array(PNG_SIGNATURE),
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", idat),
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

interface PaletteEntry {
  readonly key: number;
  readonly r: number;
  readonly g: number;
  readonly b: number;
}

function quantizeKey(r: number, g: number, b: number): number {
  return ((r >> 5) << 6) | ((g >> 5) << 3) | (b >> 6);
}

function buildPalette(
  rgba: Uint8Array,
  maxColors: number,
): { keys: Uint8Array; palette: PaletteEntry[] } {
  const counts = new Map<number, number>();
  const total = rgba.length / 4;
  for (let i = 0; i < total; i += 1) {
    if ((rgba[i * 4 + 3] ?? 0) === 0) {
      continue;
    }
    const key = quantizeKey(rgba[i * 4] ?? 0, rgba[i * 4 + 1] ?? 0, rgba[i * 4 + 2] ?? 0);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  const ranked = [...counts.entries()]
    .sort((a, b) => b[1] - a[1] || a[0] - b[0])
    .slice(0, maxColors)
    .map(([key]) => ({
      key,
      r: Math.round((((key >> 6) & 0x07) * 255) / 7),
      g: Math.round((((key >> 3) & 0x07) * 255) / 7),
      b: Math.round(((key & 0x03) * 255) / 3),
    }));
  const keys = new Uint8Array(total);
  for (let i = 0; i < total; i += 1) {
    if ((rgba[i * 4 + 3] ?? 0) === 0) {
      keys[i] = 255;
      continue;
    }
    const key = quantizeKey(rgba[i * 4] ?? 0, rgba[i * 4 + 1] ?? 0, rgba[i * 4 + 2] ?? 0);
    let best = ranked.findIndex((entry) => entry.key === key);
    if (best < 0) {
      const r = rgba[i * 4] ?? 0;
      const g = rgba[i * 4 + 1] ?? 0;
      const b = rgba[i * 4 + 2] ?? 0;
      let bestDistance = Number.POSITIVE_INFINITY;
      best = 0;
      ranked.forEach((entry, index) => {
        const distance = (r - entry.r) ** 2 + (g - entry.g) ** 2 + (b - entry.b) ** 2;
        if (distance < bestDistance) {
          bestDistance = distance;
          best = index;
        }
      });
    }
    keys[i] = best;
  }
  return { keys, palette: ranked };
}

function encodeRun(char: string, count: number): string {
  return count > 3 ? `!${count}${char}` : char.repeat(count);
}

/** Encode RGBA pixels as a sixel graphics escape sequence. */
export function encodeSixel(rgba: Uint8Array, width: number, height: number): string {
  if (width <= 0 || height <= 0 || rgba.length < width * height * 4) {
    throw new Error("Invalid sixel input");
  }
  const { keys, palette } = buildPalette(rgba, 16);
  const parts: string[] = ["\x1bPq", `"1;1;${width};${height}`];
  for (let i = 0; i < palette.length; i += 1) {
    const entry = palette[i];
    if (entry === undefined) {
      continue;
    }
    const r = Math.round((entry.r * 100) / 255);
    const g = Math.round((entry.g * 100) / 255);
    const b = Math.round((entry.b * 100) / 255);
    parts.push(`#${i};2;${r};${g};${b}`);
  }
  for (let band = 0; band < height; band += 6) {
    for (let color = 0; color < palette.length; color += 1) {
      let line = "";
      let runChar = "";
      let runCount = 0;
      let hasBits = false;
      for (let x = 0; x < width; x += 1) {
        let bits = 0;
        for (let dy = 0; dy < 6; dy += 1) {
          const y = band + dy;
          if (y >= height) {
            continue;
          }
          if (keys[y * width + x] === color) {
            bits |= 1 << dy;
          }
        }
        if (bits !== 0) {
          hasBits = true;
        }
        const char = String.fromCharCode(63 + bits);
        if (char === runChar) {
          runCount += 1;
        } else {
          if (runCount > 0) {
            line += encodeRun(runChar, runCount);
          }
          runChar = char;
          runCount = 1;
        }
      }
      if (runCount > 0) {
        line += encodeRun(runChar, runCount);
      }
      if (hasBits) {
        parts.push(`#${color}${line}`);
      }
    }
    parts.push("-");
  }
  parts.push("\x1b\\");
  return parts.join("");
}

function downscale(
  rgba: Uint8Array,
  width: number,
  height: number,
  targetWidth: number,
  targetHeight: number,
): { rgba: Uint8Array; width: number; height: number } {
  const w = Math.max(1, Math.min(width, targetWidth));
  const h = Math.max(1, Math.min(height, targetHeight));
  if (w === width && h === height) {
    return { rgba, width, height };
  }
  const out = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y += 1) {
    const sy = Math.min(height - 1, Math.floor((y * height) / h));
    for (let x = 0; x < w; x += 1) {
      const sx = Math.min(width - 1, Math.floor((x * width) / w));
      const src = (sy * width + sx) * 4;
      const dst = (y * w + x) * 4;
      out[dst] = rgba[src] ?? 0;
      out[dst + 1] = rgba[src + 1] ?? 0;
      out[dst + 2] = rgba[src + 2] ?? 0;
      out[dst + 3] = rgba[src + 3] ?? 255;
    }
  }
  return { rgba: out, width: w, height: h };
}

function toBase64(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString("base64");
}

export interface KittyCrop {
  readonly sourceY: number;
  readonly sourceHeight: number;
}

export interface KittyImageOptions {
  readonly columns?: number;
  readonly rows?: number;
  readonly imageId?: number;
  readonly moveCursor?: boolean;
  readonly transmitOnly?: boolean;
  readonly crop?: KittyCrop;
}

export interface KittyPlacementOptions extends KittyImageOptions {
  readonly imageId: number;
  readonly columns: number;
  readonly rows: number;
}

const KITTY_CHUNK_SIZE = 4096;

/** Random Kitty image id in [1, 0x7fffffff] (Konsole treats larger ids as zero). */
export function allocateImageId(): number {
  return Math.floor(Math.random() * 0x7fffffff) + 1;
}

function kittyControls(options: KittyImageOptions): string[] {
  const params = [options.transmitOnly === true ? "a=t" : "a=T", "f=100", "q=2"];
  if (options.moveCursor === false) {
    params.push("C=1");
  }
  if (options.columns !== undefined) {
    params.push(`c=${Math.max(1, Math.floor(options.columns))}`);
  }
  if (options.rows !== undefined) {
    params.push(`r=${Math.max(1, Math.floor(options.rows))}`);
  }
  if (options.imageId !== undefined) {
    params.push(`i=${options.imageId}`);
  }
  if (options.crop !== undefined) {
    params.push(`y=${options.crop.sourceY}`, `h=${options.crop.sourceHeight}`);
  }
  return params;
}

/** Encode a base64 PNG as a Kitty transmission, chunked at 4096 bytes. */
export function encodeKitty(base64Data: string, options: KittyImageOptions = {}): string {
  const base = kittyControls(options);
  if (base64Data.length <= KITTY_CHUNK_SIZE) {
    return `\x1b_G${base.join(",")};${base64Data}\x1b\\`;
  }
  const chunks: string[] = [];
  let offset = 0;
  let first = true;
  while (offset < base64Data.length) {
    const chunk = base64Data.slice(offset, offset + KITTY_CHUNK_SIZE);
    const last = offset + KITTY_CHUNK_SIZE >= base64Data.length;
    if (first) {
      chunks.push(`\x1b_G${base.join(",")},m=1;${chunk}\x1b\\`);
      first = false;
    } else if (last) {
      chunks.push(`\x1b_Gm=0;${chunk}\x1b\\`);
    } else {
      chunks.push(`\x1b_Gm=1;${chunk}\x1b\\`);
    }
    offset += KITTY_CHUNK_SIZE;
  }
  return chunks.join("");
}

/** Placement-only command referencing an already uploaded Kitty image id. */
export function kittyPlacement(options: KittyPlacementOptions): string {
  const params = [
    "a=p",
    "q=2",
    "C=1",
    `i=${options.imageId}`,
    `c=${Math.max(1, Math.floor(options.columns))}`,
    `r=${Math.max(1, Math.floor(options.rows))}`,
  ];
  if (options.crop !== undefined) {
    params.push(`y=${options.crop.sourceY}`, `h=${options.crop.sourceHeight}`);
  }
  return `\x1b_G${params.join(",")}\x1b\\`;
}

export function deleteKittyImage(imageId: number): string {
  return `\x1b_Ga=d,d=I,i=${imageId},q=2\x1b\\`;
}

export function deleteAllKittyPlacements(): string {
  return "\x1b_Ga=d,d=a,q=2\x1b\\";
}

export function deleteAllKittyImages(): string {
  return "\x1b_Ga=d,d=A,q=2\x1b\\";
}

/** Convert PNG or JPEG bytes into the PNG base64 payload Kitty accepts. */
export function kittyImageData(bytes: Uint8Array): string | null {
  if (bytes.length === 0) {
    return null;
  }
  if (isPng(bytes)) {
    return toBase64(bytes);
  }
  try {
    const decoded = decodeImage(bytes);
    return toBase64(encodePng(decoded.rgba, decoded.width, decoded.height));
  } catch {
    return null;
  }
}

/** Source crop rectangle for a Kitty image partially hidden above or below the viewport. */
export function cropImageRect(
  width: number,
  height: number,
  rows: number,
  hiddenRows: number,
  visibleRows: number,
): { readonly sourceY: number; readonly sourceHeight: number; readonly rows: number } | null {
  const safeRows = Math.max(1, Math.floor(rows));
  const hidden = Math.max(0, Math.min(safeRows - 1, Math.floor(hiddenRows)));
  const visible = Math.max(1, Math.min(safeRows - hidden, Math.floor(visibleRows)));
  if (hidden === 0 && visible >= safeRows) {
    return null;
  }
  const safeHeight = Math.max(1, Math.floor(height));
  void width;
  const sourceY = Math.floor((safeHeight * hidden) / safeRows);
  const sourceEnd = Math.ceil((safeHeight * (hidden + visible)) / safeRows);
  const sourceHeight = Math.max(1, Math.min(safeHeight, sourceEnd) - Math.min(safeHeight, sourceY));
  return { sourceY, sourceHeight, rows: visible };
}

/** Build the terminal escape sequence painting an inline image, or null if unsupported. */
export function imageEscape(
  protocol: ImageProtocol,
  bytes: Uint8Array,
  cols: number,
  rows: number,
  imageId?: number,
): string | null {
  if (protocol === "none" || bytes.length === 0) {
    return null;
  }
  const safeCols = Math.max(1, Math.floor(cols));
  const safeRows = Math.max(1, Math.floor(rows));
  if (protocol === "kitty") {
    const pngData = kittyImageData(bytes);
    if (pngData === null) {
      return null;
    }
    return encodeKitty(pngData, {
      columns: safeCols,
      rows: safeRows,
      moveCursor: false,
      ...(imageId === undefined ? {} : { imageId }),
    });
  }
  if (protocol === "iterm") {
    return `\x1b]1337;File=inline=1;width=${safeCols};height=${safeRows};preserveAspectRatio=1:${toBase64(bytes)}\x07`;
  }
  try {
    const decoded = decodeImage(bytes);
    const scaled = downscale(
      decoded.rgba,
      decoded.width,
      decoded.height,
      safeCols * 8,
      safeRows * 12,
    );
    return encodeSixel(scaled.rgba, scaled.width, scaled.height);
  } catch {
    return null;
  }
}
