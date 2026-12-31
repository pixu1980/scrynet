import type { Key, KeyName } from "./keys.js";

export const KEY_ACTIONS = [
  "open",
  "palette",
  "search",
  "bookmarks",
  "history",
  "settings",
  "help",
  "scrollDown",
  "scrollUp",
  "pageDown",
  "pageUp",
  "top",
  "bottom",
  "back",
  "forward",
  "reload",
  "bookmark",
  "export",
  "newTab",
  "closeTab",
  "nextTab",
  "prevTab",
  "quit",
  "readerToggle",
  "copyLink",
  "openExternal",
  "readLater",
  "privateTab",
  "copyBlock",
  "nextMatch",
  "prevMatch",
  "nextBlock",
  "readLaterList",
  "editor",
  "pager",
] as const;

export type KeyAction = (typeof KEY_ACTIONS)[number];

export const DEFAULT_KEYMAP: Record<KeyAction, string> = {
  open: "o",
  palette: "ctrl-k",
  search: "/",
  bookmarks: "v",
  history: "H",
  settings: "s",
  help: "?",
  scrollDown: "j",
  scrollUp: "k",
  pageDown: "d",
  pageUp: "u",
  top: "g",
  bottom: "G",
  back: "b",
  forward: "f",
  reload: "r",
  bookmark: "m",
  export: "E",
  newTab: "t",
  closeTab: "w",
  nextTab: "]",
  prevTab: "[",
  quit: "q",
  readerToggle: "R",
  copyLink: "y",
  openExternal: "O",
  readLater: "L",
  privateTab: "P",
  copyBlock: "c",
  nextMatch: "n",
  prevMatch: "N",
  nextBlock: "C",
  readLaterList: "l",
  editor: "e",
  pager: "p",
};

const NAMED_KEYS: readonly KeyName[] = [
  "up",
  "down",
  "left",
  "right",
  "enter",
  "esc",
  "backspace",
  "tab",
  "shift-tab",
  "page-up",
  "page-down",
  "home",
  "end",
  "delete",
  "ctrl-c",
  "ctrl-d",
  "ctrl-t",
  "ctrl-w",
  "ctrl-l",
  "ctrl-r",
  "ctrl-f",
  "ctrl-k",
  "ctrl-v",
  "cmd-c",
  "cmd-v",
];

const VALID_ACTIONS = new Set<string>(KEY_ACTIONS);
const VALID_NAMED_KEYS = new Set<string>(NAMED_KEYS);

export function isValidKeyString(value: string): boolean {
  if (value.length === 1) {
    return true;
  }
  return VALID_NAMED_KEYS.has(value);
}

/** Strict validation used for config.json keymap overrides. */
export function validateKeymap(raw: unknown): Record<string, string> {
  if (raw === undefined || raw === null) {
    return {};
  }
  if (typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error("Invalid keymap: expected an object mapping action names to keys");
  }
  const out: Record<string, string> = {};
  for (const [action, key] of Object.entries(raw as Record<string, unknown>)) {
    if (!VALID_ACTIONS.has(action)) {
      throw new Error(`Invalid keymap action: ${action}`);
    }
    if (typeof key !== "string" || !isValidKeyString(key)) {
      throw new Error(`Invalid keymap binding for ${action}: ${String(key)}`);
    }
    out[action] = key;
  }
  const resolved = { ...DEFAULT_KEYMAP, ...out } as Record<KeyAction, string>;
  const seen = new Map<string, string>();
  for (const action of KEY_ACTIONS) {
    const key = resolved[action];
    const existing = seen.get(key);
    if (existing !== undefined) {
      throw new Error(`Duplicate keymap binding: ${key} (${existing}, ${action})`);
    }
    seen.set(key, action);
  }
  return out;
}

/** Lenient validation used for settings.json migration. */
export function normalizeKeymap(raw: unknown): Record<string, string> {
  if (raw === undefined || raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    return {};
  }
  const out: Record<string, string> = {};
  for (const [action, key] of Object.entries(raw as Record<string, unknown>)) {
    if (VALID_ACTIONS.has(action) && typeof key === "string" && isValidKeyString(key)) {
      out[action] = key;
    }
  }
  return out;
}

export function resolveKeymap(overrides: Record<string, string> = {}): Record<KeyAction, string> {
  return { ...DEFAULT_KEYMAP, ...overrides } as Record<KeyAction, string>;
}

/** Serializable key identifier for matching parsed keys against bindings. */
export function keyString(key: Key): string | null {
  if (key.name === "char") {
    return key.char;
  }
  if (key.name === "paste" || key.name === "clipboard" || key.name === "mouse") {
    return null;
  }
  return key.name;
}

export function actionForKey(key: Key, keymap: Record<KeyAction, string>): KeyAction | null {
  const id = keyString(key);
  if (id === null) {
    return null;
  }
  for (const action of KEY_ACTIONS) {
    if (keymap[action] === id) {
      return action;
    }
  }
  return null;
}

export function keyForAction(action: KeyAction, keymap: Record<KeyAction, string>): string {
  return keymap[action];
}
