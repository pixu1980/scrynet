import { describe, expect, it } from "vitest";
import { parseKeys } from "../src/tui/keys.js";

describe("parseKeys", () => {
  it("maps printable text to one key per character", () => {
    expect(parseKeys("abc")).toEqual([
      { name: "char", char: "a" },
      { name: "char", char: "b" },
      { name: "char", char: "c" },
    ]);
    expect(parseKeys("è")).toEqual([{ name: "char", char: "è" }]);
  });

  it("maps ctrl-t and ctrl-w for Chrome-like tab shortcuts", () => {
    expect(parseKeys("\x18")).toEqual([{ name: "ctrl-t" }]);
    expect(parseKeys("\x17")).toEqual([{ name: "ctrl-w" }]);
    expect(parseKeys("\x0c")).toEqual([{ name: "ctrl-l" }]);
    expect(parseKeys("\x12")).toEqual([{ name: "ctrl-r" }]);
  });

  it("maps enter, tab, backspace and control keys", () => {
    expect(parseKeys("\r")).toEqual([{ name: "enter" }]);
    expect(parseKeys("\n")).toEqual([{ name: "enter" }]);
    expect(parseKeys("\t")).toEqual([{ name: "tab" }]);
    expect(parseKeys("\x7f")).toEqual([{ name: "backspace" }]);
    expect(parseKeys("\x03")).toEqual([{ name: "ctrl-c" }]);
    expect(parseKeys("\x04")).toEqual([{ name: "ctrl-d" }]);
  });

  it("maps CSI arrow and navigation sequences", () => {
    expect(parseKeys("\x1b[A")).toEqual([{ name: "up" }]);
    expect(parseKeys("\x1b[B")).toEqual([{ name: "down" }]);
    expect(parseKeys("\x1b[C")).toEqual([{ name: "right" }]);
    expect(parseKeys("\x1b[D")).toEqual([{ name: "left" }]);
    expect(parseKeys("\x1b[5~")).toEqual([{ name: "page-up" }]);
    expect(parseKeys("\x1b[6~")).toEqual([{ name: "page-down" }]);
    expect(parseKeys("\x1b[H")).toEqual([{ name: "home" }]);
    expect(parseKeys("\x1b[F")).toEqual([{ name: "end" }]);
    expect(parseKeys("\x1b[Z")).toEqual([{ name: "shift-tab" }]);
    expect(parseKeys("\x1b[3~")).toEqual([{ name: "delete" }]);
  });

  it("maps SS3 arrow sequences and modified arrows", () => {
    expect(parseKeys("\x1bOA")).toEqual([{ name: "up" }]);
    expect(parseKeys("\x1b[1;5B")).toEqual([{ name: "down" }]);
    expect(parseKeys("\x1bOB")).toEqual([{ name: "down" }]);
  });

  it("treats a lone escape as esc and ignores unknown CSI sequences", () => {
    expect(parseKeys("\x1b")).toEqual([{ name: "esc" }]);
    expect(parseKeys("\x1b[9;9Z")).toEqual([]);
  });

  it("parses mixed chunks in order", () => {
    expect(parseKeys("j\x1b[Bk")).toEqual([
      { name: "char", char: "j" },
      { name: "down" },
      { name: "char", char: "k" },
    ]);
  });
});

describe("parseKeys mouse", () => {
  it("parses SGR mouse press, release and wheel events", () => {
    expect(parseKeys("\x1b[<0;12;5M")).toEqual([
      { name: "mouse", button: 0, x: 12, y: 5, release: false },
    ]);
    expect(parseKeys("\x1b[<0;12;5m")).toEqual([
      { name: "mouse", button: 0, x: 12, y: 5, release: true },
    ]);
    expect(parseKeys("\x1b[<64;3;4M")).toEqual([
      { name: "mouse", button: 64, x: 3, y: 4, release: false },
    ]);
    expect(parseKeys("\x1b[<65;3;4M")).toEqual([
      { name: "mouse", button: 65, x: 3, y: 4, release: false },
    ]);
  });

  it("ignores malformed mouse sequences", () => {
    expect(parseKeys("\x1b[<0;12M")).toEqual([]);
  });
});

describe("parseKeys kitty keyboard protocol and clipboard", () => {
  it("maps CSI u keys and modifier shortcuts", () => {
    expect(parseKeys("\x1b[97u")).toEqual([{ name: "char", char: "a" }]);
    expect(parseKeys("\x1b[65;2u")).toEqual([{ name: "char", char: "A" }]);
    expect(parseKeys("\x1b[13u")).toEqual([{ name: "enter" }]);
    expect(parseKeys("\x1b[27u")).toEqual([{ name: "esc" }]);
    expect(parseKeys("\x1b[127u")).toEqual([{ name: "backspace" }]);
    expect(parseKeys("\x1b[9u")).toEqual([{ name: "tab" }]);
    expect(parseKeys("\x1b[9;2u")).toEqual([{ name: "shift-tab" }]);
    expect(parseKeys("\x1b[99;5u")).toEqual([{ name: "ctrl-c" }]);
    expect(parseKeys("\x1b[118;5u")).toEqual([{ name: "ctrl-v" }]);
    expect(parseKeys("\x1b[99;9u")).toEqual([{ name: "cmd-c" }]);
    expect(parseKeys("\x1b[118;9u")).toEqual([{ name: "cmd-v" }]);
    expect(parseKeys("\x1b[116;5u")).toEqual([{ name: "ctrl-t" }]);
    expect(parseKeys("\x1b[108;5u")).toEqual([{ name: "ctrl-l" }]);
  });

  it("parses bracketed paste payloads with newlines", () => {
    expect(parseKeys("\x1b[200~hello\nworld\x1b[201~")).toEqual([
      { name: "paste", text: "hello\nworld" },
    ]);
  });

  it("parses OSC 52 clipboard replies and ignores queries", () => {
    expect(parseKeys("\x1b]52;c;aGVsbG8=\x07")).toEqual([{ name: "clipboard", text: "hello" }]);
    expect(parseKeys("\x1b]52;c;aGVsbG8=\x1b\\")).toEqual([{ name: "clipboard", text: "hello" }]);
    expect(parseKeys("\x1b]52;c;?\x07")).toEqual([{ name: "clipboard", text: "" }]);
  });
});
