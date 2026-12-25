import { describe, expect, it } from "vitest";
import {
  buildDocument,
  findMatches,
  highlight,
  IMAGE_ROWS,
  wrapText,
} from "../src/render/document.js";

describe("wrapText", () => {
  it("leaves short lines unchanged", () => {
    expect(wrapText("short line", 40)).toEqual(["short line"]);
  });

  it("wraps on words and never exceeds the width", () => {
    const lines = wrapText("one two three four five six", 10);
    expect(lines.join(" ")).toBe("one two three four five six");
    for (const line of lines) {
      expect(line.length).toBeLessThanOrEqual(10);
    }
  });

  it("keeps a hanging indent for list items", () => {
    const lines = wrapText("- alpha beta gamma delta", 12);
    expect(lines[0]?.startsWith("- ")).toBe(true);
    expect(lines[1]?.startsWith("  ")).toBe(true);
  });

  it("hard-cuts words longer than the width", () => {
    const lines = wrapText("abcdefghijklmnop", 6);
    expect(lines).toEqual(["abcdef", "ghijkl", "mnop"]);
  });
});

describe("buildDocument", () => {
  const markdown = [
    "# Title",
    "",
    "## Section",
    "",
    "A paragraph with [a link][1].",
    "",
    "![pic](https://ex.com/i.png)",
    "",
    "```",
    "const x = 1;",
    "```",
    "",
    "> quoted",
    "",
    "---",
    "",
    "## Links",
    "[1] https://ex.com/a",
  ].join("\n");

  const images = [{ index: 1, alt: "pic", url: "https://ex.com/i.png" }];
  const doc = buildDocument(markdown, 80, images);

  it("assigns styles per markdown construct", () => {
    const byText = (needle: string) => doc.find((line) => line.text.includes(needle));
    expect(byText("# Title")?.style).toBe("heading");
    expect(byText("A paragraph")?.style).toBe("text");
    expect(byText("const x = 1;")?.style).toBe("code");
    expect(byText("> quoted")?.style).toBe("quote");
    expect(byText("---")?.style).toBe("rule");
    expect(byText("[1] https://ex.com/a")?.style).toBe("links");
  });

  it("records the image on its line", () => {
    const imageLine = doc.find((line) => line.style === "image");
    expect(imageLine?.image).toEqual(images[0]);
    expect(imageLine?.text).toBe("[img 1: pic] https://ex.com/i.png");
  });

  it("splits inline images out of text lines into image rows with reserved height", () => {
    const doc = buildDocument("Hello ![pic](https://ex.com/i.png) world", 80, [
      { index: 1, alt: "pic", url: "https://ex.com/i.png" },
    ]);
    const visible = doc
      .map((line) => [line.style, line.text] as const)
      .filter(([, text]) => text.length > 0);
    expect(visible).toEqual([
      ["text", "Hello"],
      ["image", "[img 1: pic] https://ex.com/i.png"],
      ["text", "world"],
    ]);
    expect(doc.filter((line) => line.text === "").length).toBe(IMAGE_ROWS - 1);
  });

  it("wraps lines to the requested width", () => {
    const narrow = buildDocument("word ".repeat(30), 20, []);
    for (const line of narrow) {
      expect(line.text.length).toBeLessThanOrEqual(20);
    }
  });
});

describe("search", () => {
  const lines = buildDocument("# Hello\n\nworld hello\n\nnothing", 80, []);

  it("finds matching line indexes case-insensitively", () => {
    expect(findMatches(lines, "HELLO")).toEqual([0, 2]);
    expect(findMatches(lines, "zzz")).toEqual([]);
    expect(findMatches(lines, "")).toEqual([]);
  });

  it("highlights every occurrence with inverse video", () => {
    expect(highlight("hello world hello", "hello", false)).toBe(
      "\x1b[7mhello\x1b[27m world \x1b[7mhello\x1b[27m",
    );
  });

  it("uses a distinct style for the active match and escapes regex chars", () => {
    const active = highlight("a.b a.b", "a.b", true);
    expect(active).toContain("\x1b[1;7ma.b\x1b[0m");
    expect(highlight("no match", "zzz", false)).toBe("no match");
  });
});
