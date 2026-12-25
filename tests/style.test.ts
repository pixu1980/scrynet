import { describe, expect, it } from "vitest";
import { renderLine, renderLineWithHits } from "../src/render/style.js";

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
    expect(h2).toContain("\x1b[1;36m");
    const h1 = renderLine("# Page title", { style: "heading", links: [] });
    expect(h1).toContain("\x1b[1;4;96mPage title");
    const h3 = renderLine("### Small title", { style: "heading", links: [] });
    expect(h3).toContain("\x1b[1mSmall title");
  });

  it("renders quote markers and list bullets", () => {
    const quote = renderLine("> quoted words", { style: "quote", links: [] });
    expect(quote).toContain("│ quoted words");
    expect(quote).toContain("\x1b[3;90m");
    const bullet = renderLine("- first item", { style: "list", links: [] });
    expect(bullet).toContain("\x1b[36m• \x1b[39mfirst item");
    const ordered = renderLine("1. ordered item", { style: "list", links: [] });
    expect(ordered).toContain("\x1b[90m1. \x1b[39mordered item");
  });

  it("wraps reference links in OSC 8 with underline and a dim reference number", () => {
    const out = renderLine("see [next][1] now", { style: "text", links });
    expect(out).toContain("\x1b]8;;https://ex.com/next\x1b\\");
    expect(out).toContain("\x1b]8;;\x1b\\");
    expect(out).toContain("\x1b[4;94mnext\x1b[24;39m");
    expect(out).toContain("[1]");
    expect(out).toContain("see ");
    expect(out).toContain(" now");
  });

  it("renders inline links with OSC 8 using the inline URL", () => {
    const out = renderLine("go [there](https://inline.ex/x)", { style: "text", links: [] });
    expect(out).toContain("\x1b]8;;https://inline.ex/x\x1b\\");
    expect(out).toContain("\x1b[4;94mthere\x1b[24;39m");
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
    expect(out).toContain("\x1b[36mcode\x1b[39m");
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

  it("styles link-list and rule rows dimmed", () => {
    expect(renderLine("[1] https://ex.com/next", { style: "links", links })).toContain("\x1b[90m");
    expect(renderLine("---", { style: "rule", links: [] })).toContain("\x1b[90m");
  });
});

describe("renderLineWithHits", () => {
  it("returns no hits for plain lines", () => {
    expect(renderLineWithHits("plain", { style: "text", links }).hits).toEqual([]);
  });

  it("returns link hit columns covering visible link text and its reference number", () => {
    const out = renderLineWithHits("see [next][1] now", { style: "text", links });
    expect(out.hits).toEqual([{ start: 4, end: 11, url: "https://ex.com/next", index: 1 }]);
    expect(out.text).toContain("\x1b]8;;https://ex.com/next\x1b\\");
  });

  it("accounts for quote and bullet prefixes in hit columns", () => {
    const quote = renderLineWithHits("> go [there](https://inline.ex/x)", {
      style: "quote",
      links: [],
    });
    expect(quote.hits).toEqual([{ start: 5, end: 10, url: "https://inline.ex/x", index: null }]);
    const bullet = renderLineWithHits("- [next][1]", { style: "list", links });
    expect(bullet.hits).toEqual([{ start: 2, end: 9, url: "https://ex.com/next", index: 1 }]);
  });

  it("accounts for heading prefix removal when computing hits", () => {
    const out = renderLineWithHits("## Read [next][1]", { style: "heading", links });
    expect(out.hits[0]?.start).toBe(5);
  });
});
