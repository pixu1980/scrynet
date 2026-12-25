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
