import { describe, expect, it } from "vitest";
import { renderLine, renderLineWithHits, visibleText } from "../src/render/style.js";

const links = [
  { index: 1, text: "next", url: "https://ex.com/next" },
  { index: 2, text: "other", url: "https://ex.com/other" },
];

describe("renderLine", () => {
  it("passes plain text through unchanged", () => {
    expect(renderLine("plain text", { style: "text", links: [] })).toBe("plain text");
  });

  it("styles headings without the hash marker, by level", () => {
    const h2 = renderLine("## Section title", { style: "heading", links: [] });
    expect(h2).not.toContain("#");
    expect(h2).toContain("Section title");
    expect(h2).toContain("\x1b[1mSection title");
    const h1 = renderLine("# Page title", { style: "heading", links: [] });
    expect(h1).toContain("\x1b[1;4mPage title");
    const h3 = renderLine("### Small title", { style: "heading", links: [] });
    expect(h3).toContain("\x1b[1;2mSmall title");
  });

  it("renders quote markers and list bullets", () => {
    const quote = renderLine("> quoted words", { style: "quote", links: [] });
    expect(quote).toContain("│ quoted words");
    expect(quote).toContain("\x1b[3;2m");
    const bullet = renderLine("- first item", { style: "list", links: [] });
    expect(bullet).toContain("\x1b[2m• \x1b[22mfirst item");
    const ordered = renderLine("1. ordered item", { style: "list", links: [] });
    expect(ordered).toContain("\x1b[2m1. \x1b[22mordered item");
  });

  it("wraps reference links in OSC 8 with underline and hides the reference number", () => {
    const out = renderLine("see [next][1] now", { style: "text", links });
    expect(out).toContain("\x1b]8;;https://ex.com/next\x1b\\");
    expect(out).toContain("\x1b]8;;\x1b\\");
    expect(out).toContain("\x1b[4mnext\x1b[24m");
    expect(out).not.toContain("[1]");
    expect(out).toContain("see ");
    expect(out).toContain(" now");
  });

  it("renders inline links with OSC 8 using the inline URL", () => {
    const out = renderLine("go [there](https://inline.ex/x)", { style: "text", links: [] });
    expect(out).toContain("\x1b]8;;https://inline.ex/x\x1b\\");
    expect(out).toContain("\x1b[4mthere\x1b[24m");
  });

  it("keeps unknown reference numbers as plain text", () => {
    const out = renderLine("see [next][9]", { style: "text", links });
    expect(out).not.toContain("\x1b]8;;");
    expect(out).toContain("[next][9]");
  });

  it("styles bold, italic and inline code", () => {
    const out = renderLine("A **bold** and *italic* and `code` word", { style: "text", links: [] });
    expect(out).toContain("\x1b[1mbold\x1b[22m");
    expect(out).toContain("\x1b[3mitalic\x1b[23m");
    expect(out).toContain("\x1b[2mcode\x1b[22m");
    expect(out).not.toContain("**");
    expect(out).not.toContain("`code`");
  });

  it("highlights search matches over the plain visible text", () => {
    const active = renderLine("content words", {
      style: "text",
      links: [],
      search: { query: "content", active: true },
    });
    expect(active).toBe("\x1b[1;7mcontent\x1b[0m words");
    const normal = renderLine("content words", {
      style: "text",
      links: [],
      search: { query: "content", active: false },
    });
    expect(normal).toBe("\x1b[7mcontent\x1b[27m words");
  });

  it("highlights matches inside bold and links without breaking escapes", () => {
    const out = renderLine("[next][1]", {
      style: "text",
      links,
      search: { query: "next", active: true },
    });
    expect(out).toContain("\x1b]8;;https://ex.com/next\x1b\\");
    expect(out).toContain("\x1b[1;7mnext\x1b[0m");
  });

  it("strips raw control characters from content, urls and query", () => {
    const out = renderLine("bad\x1b[31mred", {
      style: "text",
      links: [],
      search: { query: "red", active: false },
    });
    expect(out).not.toContain("\x1b[31m");
    expect(out).toContain("red");
  });

  it("cannot be tricked into emitting extra OSC 8 sequences from content", () => {
    const evil = renderLine("[x](https://ex.com/a)\x1b]8;;https://evil.ex\x1b\\", {
      style: "text",
      links: [],
    });
    expect(evil.split("\x1b]8;;").length - 1).toBe(2);
    expect(evil).not.toContain("\x1b]8;;https://evil.ex");
  });

  it("styles link-list and rule rows dimmed with no color codes", () => {
    expect(renderLine("[1] https://ex.com/next", { style: "links", links })).toContain("\x1b[2m");
    expect(renderLine("---", { style: "rule", links: [] })).toContain("\x1b[2m");
    expect(renderLine("---", { style: "rule", links: [] })).not.toMatch(/\[[0-9;]*3[0-7]m/);
  });
});

describe("renderLineWithHits", () => {
  it("returns no hits for plain lines", () => {
    expect(renderLineWithHits("plain", { style: "text", links }).hits).toEqual([]);
  });

  it("returns link hit columns covering visible link text and its reference number", () => {
    const out = renderLineWithHits("see [next][1] now", { style: "text", links });
    expect(out.hits).toEqual([{ start: 4, end: 8, url: "https://ex.com/next", index: 1 }]);
    expect(out.text).toContain("\x1b]8;;https://ex.com/next\x1b\\");
  });

  it("accounts for quote and bullet prefixes in hit columns", () => {
    const quote = renderLineWithHits("> go [there](https://inline.ex/x)", {
      style: "quote",
      links: [],
    });
    expect(quote.hits).toEqual([{ start: 5, end: 10, url: "https://inline.ex/x", index: null }]);
    const bullet = renderLineWithHits("- [next][1]", { style: "list", links });
    expect(bullet.hits).toEqual([{ start: 2, end: 6, url: "https://ex.com/next", index: 1 }]);
  });

  it("accounts for heading prefix removal when computing hits", () => {
    const out = renderLineWithHits("## Read [next][1]", { style: "heading", links });
    expect(out.hits[0]?.start).toBe(5);
  });
});

describe("visibleText", () => {
  it("returns plain visible text for copy and selection", () => {
    expect(visibleText("# Title", "heading", [])).toBe("Title");
    expect(visibleText("> Quoted words", "quote", [])).toBe("│ Quoted words");
    expect(visibleText("- item one", "list", [])).toBe("• item one");
    expect(visibleText("A **bold** and *italic* word", "text", [])).toBe("A bold and italic word");
    expect(visibleText("see [next][1] now", "text", links)).toBe("see next now");
    expect(visibleText("[there](https://inline.ex/x)", "text", [])).toBe("there");
    expect(visibleText("", "text", [])).toBe("");
  });
});

describe("selection rendering", () => {
  it("highlights the selected visible column range with inverse video", () => {
    const out = renderLine("hello world", {
      style: "text",
      links: [],
      selection: { start: 6, end: 11 },
    });
    expect(out).toBe("hello \x1b[7mworld\x1b[27m");
  });

  it("keeps OSC 8 links and reference numbers inside a selection", () => {
    const out = renderLine("see [next][1]", {
      style: "text",
      links,
      selection: { start: 4, end: 8 },
    });
    expect(out).toContain("\x1b]8;;https://ex.com/next\x1b\\");
    expect(out).toContain("\x1b[7mnext\x1b[27m");
  });

  it("counts prefix columns for selection on quotes and bullets", () => {
    const out = renderLine("- item one", {
      style: "list",
      links: [],
      selection: { start: 2, end: 6 },
    });
    expect(out).toContain("\x1b[7mitem\x1b[27m");
  });
});

describe("raw markdown fallbacks", () => {
  it("renders non-http markdown links as their visible text only", () => {
    const out = renderLine("Vedi [Commenti](#cComments) e [altro](relative)", {
      style: "text",
      links: [],
    });
    expect(out).toBe("Vedi Commenti e altro");
  });

  it("renders leftover markdown images as placeholders", () => {
    const out = renderLine("x ![Icona](https://ex.com/i.svg) y", { style: "text", links: [] });
    expect(out).toBe("x [image: Icona] y");
  });
});

describe("literal asterisks in the tokenizer", () => {
  it("keeps multiplication and trailing asterisks visible", () => {
    expect(renderLine("2 * 3 = 6", { style: "text", links: [] })).toBe("2 * 3 = 6");
    expect(renderLine("5*3=15", { style: "text", links: [] })).toBe("5*3=15");
    expect(renderLine("field*", { style: "text", links: [] })).toBe("field*");
  });

  it("still styles matched emphasis around literal-looking text", () => {
    const out = renderLine("**a * b**", { style: "text", links: [] });
    expect(out).toContain("\x1b[1ma * b\x1b[22m");
  });
});

describe("adjacent emphasis runs", () => {
  it("parses **A***B* as bold A followed by italic B without literal markers", () => {
    const out = renderLine("**A***B*", { style: "text", links: [] });
    expect(out).not.toContain("*");
    expect(out).toContain("\x1b[1mA\x1b[22m");
    expect(out).toContain("\x1b[3mB\x1b[23m");
  });

  it("parses *A***B** as italic A followed by bold B", () => {
    const out = renderLine("*A***B**", { style: "text", links: [] });
    expect(out).not.toContain("*");
    expect(out).toContain("\x1b[3mA\x1b[23m");
    expect(out).toContain("\x1b[1mB\x1b[22m");
  });
});
