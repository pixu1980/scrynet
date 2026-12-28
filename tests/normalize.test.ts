import { describe, expect, it } from "vitest";
import { normalizeMarkdown } from "../src/render/normalize.js";

describe("normalizeMarkdown cleanup and dedupe", () => {
  it("normalizes whitespace and blank runs while preserving code, lists and tables", () => {
    const input = [
      "# Title   ",
      "",
      "",
      "",
      "Paragraph   with   extra   spaces",
      "",
      "- item one",
      "- item two",
      "",
      "| A | B |",
      "| 1 | 2 |",
      "",
      "```",
      "  const x = 1;",
      "",
      "  const y = 2;",
      "```",
    ].join("\n");
    const out = normalizeMarkdown(input);
    expect(out).toBe(
      [
        "# Title",
        "",
        "Paragraph with extra spaces",
        "",
        "- item one",
        "- item two",
        "",
        "| A | B |",
        "| 1 | 2 |",
        "",
        "```",
        "  const x = 1;",
        "",
        "  const y = 2;",
        "```",
      ].join("\n"),
    );
  });

  it("drops repeated label-only eyebrows and boilerplate badges", () => {
    const input = [
      "Real content",
      "",
      "News to go",
      "",
      "News to  go",
      "",
      "News to go",
      "",
      "More content",
      "",
      "Badge",
      "",
      "Badge",
      "",
      "Badge",
    ].join("\n");
    const out = normalizeMarkdown(input);
    expect(out).toBe(["Real content", "", "More content"].join("\n"));
  });

  it("keeps a single label-only block when it is not a repeated badge", () => {
    expect(normalizeMarkdown("Intro\n\nNews to go\n\nOutro")).toBe(
      ["Intro", "", "News to go", "", "Outro"].join("\n"),
    );
  });

  it("collapses consecutive duplicate paragraphs, headings and sections", () => {
    const paragraph = "This is a duplicated paragraph that should appear once.";
    const input = [
      "## Duplicate heading",
      "",
      "## Duplicate heading",
      "",
      paragraph,
      "",
      paragraph,
      "",
      "## Section",
      "",
      "Section body text that repeats as a whole section.",
      "",
      "## Section",
      "",
      "Section body text that repeats as a whole section.",
      "",
      "Tail",
    ].join("\n");
    const out = normalizeMarkdown(input);
    expect(out).toBe(
      [
        "## Duplicate heading",
        "",
        paragraph,
        "",
        "## Section",
        "",
        "Section body text that repeats as a whole section.",
        "",
        "Tail",
      ].join("\n"),
    );
  });

  it("keeps distinct links, repeated list items, table rows and link definitions", () => {
    const input = [
      "Same [label][1] link",
      "",
      "Same [label][2] link",
      "",
      "- [same][1]",
      "- [same][1]",
      "- [same][2]",
      "",
      "| A | B |",
      "| A | B |",
      "-----",
      "| A | B |",
      "",
      "## Links",
      "[1] https://ex.com/a",
      "[2] https://ex.com/b",
    ].join("\n");
    const out = normalizeMarkdown(input);
    expect(out).toContain("Same [label][1] link\n\nSame [label][2] link");
    expect(out).toContain("- [same][1]\n- [same][1]\n- [same][2]");
    expect(out).toContain("| A | B |\n| A | B |\n-----\n| A | B |");
    expect(out).toContain("## Links\n[1] https://ex.com/a\n[2] https://ex.com/b");
  });

  it("is idempotent on mixed content", () => {
    const input = [
      "Intro",
      "",
      "News to go",
      "",
      "News to go",
      "",
      "News to go",
      "",
      "Repeated paragraph.",
      "",
      "Repeated paragraph.",
      "",
      "- item a",
      "- item a",
      "",
      "| H | V |",
      "| H | V |",
      "",
      "```",
      "line 1",
      "",
      "line 2",
      "```",
      "",
      "## Links",
      "[1] https://ex.com/a",
    ].join("\n");
    const once = normalizeMarkdown(input);
    expect(normalizeMarkdown(once)).toBe(once);
  });
});
