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
  | "ctrl-r";

export interface MouseKey {
  readonly name: "mouse";
  readonly button: number;
  readonly x: number;
  readonly y: number;
  readonly release: boolean;
}

export type Key =
  { readonly name: KeyName } | { readonly name: "char"; readonly char: string } | MouseKey;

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

/** Parse a raw stdin chunk into terminal key events. */
export function parseKeys(chunk: string): Key[] {
  const keys: Key[] = [];
  let index = 0;
  while (index < chunk.length) {
    const rest = chunk.slice(index);
    if (rest.startsWith(ESC)) {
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
