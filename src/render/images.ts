import { inflateSync } from "node:zlib";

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
  const alt = image.alt.length > 0 ? `: ${image.alt}` : "";
  return `[img ${image.index}${alt}] ${image.url}`;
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

export interface DecodedPng {
  readonly width: number;
  readonly height: number;
  readonly rgba: Uint8Array;
}

/** Decode a non-interlaced 8-bit PNG (RGB or RGBA) into RGBA pixels. */
export function decodePng(bytes: Uint8Array): DecodedPng {
  const signature = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  if (bytes.length < 8 || signature.some((value, index) => bytes[index] !== value)) {
    throw new Error("Not a PNG");
  }
  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = 0;
  let interlace = 0;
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
    } else if (type === "IDAT") {
      idat.push(bytes.subarray(start, end));
    } else if (type === "IEND") {
      break;
    }
    offset = end + 4;
  }
  if (bitDepth !== 8 || interlace !== 0 || (colorType !== 2 && colorType !== 6)) {
    throw new Error("Unsupported PNG format");
  }
  if (width <= 0 || height <= 0 || idat.length === 0) {
    throw new Error("Incomplete PNG");
  }
  const channels = colorType === 6 ? 4 : 3;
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
    rgba[i * 4] = pixels[i * channels] ?? 0;
    rgba[i * 4 + 1] = pixels[i * channels + 1] ?? 0;
    rgba[i * 4 + 2] = pixels[i * channels + 2] ?? 0;
    rgba[i * 4 + 3] = channels === 4 ? (pixels[i * channels + 3] ?? 255) : 255;
  }
  return { width, height, rgba };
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

const BASE64_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

function toBase64(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i += 3) {
    const a = bytes[i] ?? 0;
    const b = bytes[i + 1];
    const c = bytes[i + 2];
    out += BASE64_ALPHABET[a >> 2] ?? "";
    out += BASE64_ALPHABET[((a & 0x03) << 4) | ((b ?? 0) >> 4)] ?? "";
    out += b === undefined ? "=" : (BASE64_ALPHABET[((b & 0x0f) << 2) | ((c ?? 0) >> 6)] ?? "");
    out += c === undefined ? "=" : (BASE64_ALPHABET[c & 0x3f] ?? "");
  }
  return out;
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

/** Build the terminal escape sequence painting an inline image, or null if unsupported. */
export function imageEscape(
  protocol: ImageProtocol,
  bytes: Uint8Array,
  cols: number,
  rows: number,
): string | null {
  if (protocol === "none" || bytes.length === 0) {
    return null;
  }
  const safeCols = Math.max(1, Math.floor(cols));
  const safeRows = Math.max(1, Math.floor(rows));
  if (protocol === "kitty") {
    return `\x1b_Ga=T,f=100,c=${safeCols},r=${safeRows};${toBase64(bytes)}\x1b\\`;
  }
  if (protocol === "iterm") {
    return `\x1b]1337;File=inline=1;width=${safeCols};height=${safeRows};preserveAspectRatio=1:${toBase64(bytes)}\x07`;
  }
  try {
    const decoded = decodePng(bytes);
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
