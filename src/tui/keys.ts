export type KeyName =
  | "up"
  | "down"
  | "left"
  | "right"
  | "enter"
  | "esc"
  | "backspace"
  | "tab"
  | "shift-tab"
  | "page-up"
  | "page-down"
  | "home"
  | "end"
  | "delete"
  | "ctrl-c"
  | "ctrl-d"
  | "ctrl-t"
  | "ctrl-w"
  | "ctrl-l"
  | "ctrl-r"
  | "ctrl-f"
  | "ctrl-k"
  | "ctrl-v"
  | "cmd-c"
  | "cmd-v";

export interface MouseKey {
  readonly name: "mouse";
  readonly button: number;
  readonly x: number;
  readonly y: number;
  readonly release: boolean;
}

export type Key =
  | { readonly name: KeyName }
  | { readonly name: "char"; readonly char: string }
  | { readonly name: "paste"; readonly text: string }
  | { readonly name: "clipboard"; readonly text: string }
  | MouseKey;

const CSI_KEYS: Record<string, KeyName> = {
  A: "up",
  B: "down",
  C: "right",
  D: "left",
  H: "home",
  F: "end",
  Z: "shift-tab",
  "5": "page-up",
  "6": "page-down",
  "1": "home",
  "4": "end",
  "3": "delete",
};

const CONTROL_KEYS: Record<string, KeyName> = {
  "\r": "enter",
  "\n": "enter",
  "\t": "tab",
  "\x7f": "backspace",
  "\b": "backspace",
  "\x03": "ctrl-c",
  "\x04": "ctrl-d",
  "\x18": "ctrl-t",
  "\x17": "ctrl-w",
  "\x0c": "ctrl-l",
  "\x12": "ctrl-r",
  "\x06": "ctrl-f",
  "\x0b": "ctrl-k",
};

const ESC = "\x1b";

interface CsiMatch {
  readonly body: string;
  readonly final: string;
  readonly length: number;
}

function readCsi(rest: string): CsiMatch | null {
  if (!rest.startsWith(`${ESC}[`)) {
    return null;
  }
  let body = "";
  for (let index = 2; index < rest.length; index += 1) {
    const char = rest[index] ?? "";
    if ((char >= "0" && char <= "9") || char === ";") {
      body += char;
      continue;
    }
    const isFinal = (char >= "A" && char <= "Z") || (char >= "a" && char <= "z") || char === "~";
    if (!isFinal) {
      return null;
    }
    return { body, final: char, length: index + 1 };
  }
  return null;
}

interface MouseMatch {
  readonly button: number;
  readonly x: number;
  readonly y: number;
  readonly release: boolean;
  readonly length: number;
}

function readSgrMouse(rest: string): MouseMatch | null {
  if (!rest.startsWith(`${ESC}[<`)) {
    return null;
  }
  let index = 3;
  let body = "";
  while (index < rest.length) {
    const char = rest[index] ?? "";
    if ((char >= "0" && char <= "9") || char === ";") {
      body += char;
      index += 1;
      continue;
    }
    if (char === "M" || char === "m") {
      const parts = body.split(";");
      if (parts.length !== 3) {
        return null;
      }
      const button = Number(parts[0]);
      const x = Number(parts[1]);
      const y = Number(parts[2]);
      if (![button, x, y].every((value) => Number.isInteger(value))) {
        return null;
      }
      return { button, x, y, release: char === "m", length: index + 1 };
    }
    return null;
  }
  return null;
}

function readSs3(rest: string): { final: string; length: number } | null {
  if (!rest.startsWith(`${ESC}O`) || rest.length < 3) {
    return null;
  }
  const final = rest[2] ?? "";
  if (!((final >= "A" && final <= "Z") || (final >= "a" && final <= "z"))) {
    return null;
  }
  return { final, length: 3 };
}

function csiKey(body: string, final: string): KeyName | null {
  if (final === "~") {
    return CSI_KEYS[body] ?? null;
  }
  if (final === "Z") {
    return body.length === 0 ? "shift-tab" : null;
  }
  return CSI_KEYS[final] ?? null;
}

interface CsiUKey {
  readonly key: Key;
  readonly length: number;
}

function readCsiU(rest: string): CsiUKey | null {
  if (!rest.startsWith(`${ESC}[`)) {
    return null;
  }
  let index = 2;
  let codepoint = "";
  while (index < rest.length) {
    const char = rest[index] ?? "";
    if (char >= "0" && char <= "9") {
      codepoint += char;
      index += 1;
      continue;
    }
    break;
  }
  if (codepoint.length === 0) {
    return null;
  }
  let modifiers = 1;
  if ((rest[index] ?? "") === ";") {
    index += 1;
    let mods = "";
    while (index < rest.length) {
      const char = rest[index] ?? "";
      if (char >= "0" && char <= "9") {
        mods += char;
        index += 1;
        continue;
      }
      break;
    }
    modifiers = Number(mods.length > 0 ? mods : "1");
  }
  // Skip alternate-key / event-type sub-parameters (e.g. :2).
  while ((rest[index] ?? "") === ":") {
    index += 1;
    while (index < rest.length) {
      const char = rest[index] ?? "";
      if (char >= "0" && char <= "9") {
        index += 1;
        continue;
      }
      break;
    }
  }
  if ((rest[index] ?? "") !== "u") {
    return null;
  }
  const length = index + 1;
  const bits = Math.max(0, modifiers - 1);
  const shift = (bits & 1) !== 0;
  const alt = (bits & 2) !== 0;
  const ctrl = (bits & 4) !== 0;
  const superKey = (bits & 8) !== 0;
  const code = Number(codepoint);
  if (superKey) {
    if (code === 99) {
      return { key: { name: "cmd-c" }, length };
    }
    if (code === 118) {
      return { key: { name: "cmd-v" }, length };
    }
    return { key: { name: "esc" }, length };
  }
  if (ctrl && alt) {
    return { key: { name: "esc" }, length };
  }
  if (ctrl) {
    if (code === 99) {
      return { key: { name: "ctrl-c" }, length };
    }
    if (code === 118) {
      return { key: { name: "ctrl-v" }, length };
    }
    const map: Record<number, KeyName> = {
      116: "ctrl-t",
      119: "ctrl-w",
      108: "ctrl-l",
      114: "ctrl-r",
      102: "ctrl-f",
      107: "ctrl-k",
    };
    const name = map[code];
    return { key: name === undefined ? { name: "esc" } : { name }, length };
  }
  if (code === 13) {
    return { key: { name: "enter" }, length };
  }
  if (code === 27) {
    return { key: { name: "esc" }, length };
  }
  if (code === 127) {
    return { key: { name: "backspace" }, length };
  }
  if (code === 9) {
    return { key: { name: shift ? "shift-tab" : "tab" }, length };
  }
  if (code === 32) {
    return { key: { name: "char", char: " " }, length };
  }
  if (code >= 32) {
    const raw = String.fromCodePoint(code);
    const char = shift ? raw.toUpperCase() : raw;
    return { key: { name: "char", char }, length };
  }
  return { key: { name: "esc" }, length };
}

const PASTE_START = `${ESC}[200~`;
const PASTE_END = `${ESC}[201~`;

function readPaste(rest: string): { key: Key; length: number } | null {
  if (!rest.startsWith(PASTE_START)) {
    return null;
  }
  const end = rest.indexOf(PASTE_END, PASTE_START.length);
  if (end < 0) {
    return null;
  }
  return {
    key: { name: "paste", text: rest.slice(PASTE_START.length, end) },
    length: end + PASTE_END.length,
  };
}

function readClipboardReply(rest: string): { key: Key; length: number } | null {
  if (!rest.startsWith(`${ESC}]52;`)) {
    return null;
  }
  let end = -1;
  let terminator = 1;
  for (let i = 4; i < rest.length; i += 1) {
    const char = rest[i] ?? "";
    if (char === "\x07") {
      end = i;
      terminator = 1;
      break;
    }
    if (char === ESC && (rest[i + 1] ?? "") === "\\") {
      end = i;
      terminator = 2;
      break;
    }
  }
  if (end < 0) {
    return null;
  }
  const payload = rest.slice(`${ESC}]52;`.length, end);
  const separator = payload.indexOf(";");
  const data = separator >= 0 ? payload.slice(separator + 1) : payload;
  const text = data === "?" ? "" : Buffer.from(data, "base64").toString("utf8");
  return { key: { name: "clipboard", text }, length: end + terminator };
}

/** Parse a raw stdin chunk into terminal key events. */
export function parseKeys(chunk: string): Key[] {
  const keys: Key[] = [];
  let index = 0;
  while (index < chunk.length) {
    const rest = chunk.slice(index);
    if (rest.startsWith(ESC)) {
      const paste = readPaste(rest);
      if (paste !== null) {
        keys.push(paste.key);
        index += paste.length;
        continue;
      }
      const clipboard = readClipboardReply(rest);
      if (clipboard !== null) {
        keys.push(clipboard.key);
        index += clipboard.length;
        continue;
      }
      const csiU = readCsiU(rest);
      if (csiU !== null) {
        keys.push(csiU.key);
        index += csiU.length;
        continue;
      }
      if (rest.startsWith(`${ESC}[<`)) {
        const mouse = readSgrMouse(rest);
        if (mouse !== null) {
          keys.push({
            name: "mouse",
            button: mouse.button,
            x: mouse.x,
            y: mouse.y,
            release: mouse.release,
          });
          index += mouse.length;
        } else {
          let skip = 3;
          while (skip < rest.length) {
            const char = rest[skip] ?? "";
            skip += 1;
            if (char >= "A" && char <= "z") {
              break;
            }
          }
          index += skip;
        }
        continue;
      }
      const csi = readCsi(rest);
      if (csi !== null) {
        const name = csiKey(csi.body, csi.final);
        if (name !== null) {
          keys.push({ name });
        }
        index += csi.length;
        continue;
      }
      const ss3 = readSs3(rest);
      if (ss3 !== null) {
        if (ss3.final === "A") {
          keys.push({ name: "up" });
        } else if (ss3.final === "B") {
          keys.push({ name: "down" });
        } else if (ss3.final === "C") {
          keys.push({ name: "right" });
        } else if (ss3.final === "D") {
          keys.push({ name: "left" });
        } else if (ss3.final === "H") {
          keys.push({ name: "home" });
        } else if (ss3.final === "F") {
          keys.push({ name: "end" });
        }
        index += ss3.length;
        continue;
      }
      if (rest.length === 1) {
        keys.push({ name: "esc" });
        index += 1;
        continue;
      }
      // Unknown escape sequence: swallow ESC and continue with the next byte.
      keys.push({ name: "esc" });
      index += 1;
      continue;
    }
    const control = CONTROL_KEYS[rest[0] ?? ""];
    if (control !== undefined) {
      keys.push({ name: control });
      index += 1;
      continue;
    }
    const codePoint = rest.codePointAt(0);
    if (codePoint === undefined) {
      break;
    }
    const char = String.fromCodePoint(codePoint);
    keys.push({ name: "char", char });
    index += char.length;
  }
  return keys;
}
