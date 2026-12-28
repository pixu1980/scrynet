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

describe("ilfattoquotidiano cleanup and dedupe patterns", () => {
  it("drops CTAs, counters and repeated byline/bio blocks with one compact author representation", () => {
    const input = [
      "# Sezione",
      "",
      "### [Titolo uno][1]",
      "",
      "Excerpt uno con abbastanza parole per essere utile.",
      "",
      "[Leggi articolo][2]",
      "",
      "[di Mario Rossi][3]",
      "",
      "Giornalista",
      "",
      "[(5)][4]",
      "",
      "### [Titolo due][5]",
      "",
      "Excerpt due con abbastanza parole per essere utile.",
      "",
      "[Leggi articolo][6]",
      "",
      "[di Mario Rossi][3]",
      "",
      "[(0)][7]",
      "",
      "### [Titolo uno][1]",
      "",
      "Excerpt uno con abbastanza parole per essere utile.",
      "",
      "[Leggi articolo][2]",
      "",
      "- [di Anna Bianchi][8]",
      "- [di Mario Rossi][3]",
      "- [di Anna Bianchi][8]",
      "",
      "- [di Anna Bianchi][8]",
      "- [di Carlo Verdi][9]",
    ].join("\n");
    const out = normalizeMarkdown(input);
    expect(out).not.toContain("Leggi articolo");
    expect(out).not.toContain("(0)");
    expect((out.match(/Titolo uno/g) ?? []).length).toBe(1);
    expect((out.match(/Excerpt uno/g) ?? []).length).toBe(1);
    expect((out.match(/Titolo due/g) ?? []).length).toBe(1);
    expect((out.match(/Excerpt due/g) ?? []).length).toBe(1);
    expect((out.match(/di Mario Rossi/g) ?? []).length).toBe(1);
    expect((out.match(/Giornalista/g) ?? []).length).toBe(1);
    expect((out.match(/\(5\)/g) ?? []).length).toBe(1);
    expect(out).toContain(
      "- [Titolo uno][1] — Excerpt uno con abbastanza parole per essere utile.",
    );
    expect(out).toContain(
      "- [Titolo due][5] — Excerpt due con abbastanza parole per essere utile.",
    );
    expect(out).toContain("[di Mario Rossi][3] — Giornalista (5)");
    expect(out).toContain("- [di Anna Bianchi][8]\n- [di Carlo Verdi][9]");
    expect((out.match(/di Anna Bianchi/g) ?? []).length).toBe(1);
    expect(normalizeMarkdown(out)).toBe(out);
  });

  it("drops avatar images, merges inline bio role/count runs and keeps first nonzero count", () => {
    const input = [
      "![Mario Rossi](https://example.com/wp-content/img/autori/mario.jpg)",
      "",
      "[di Mario Rossi][1]",
      "",
      "Giornalista",
      "",
      "(4)",
      "",
      "![Mario Rossi](https://example.com/wp-content/img/autori/mario.jpg)",
      "",
      "[di Mario Rossi][1]",
      "",
      "(0)",
      "",
      "[di Mario Rossi][1] [(0)][2]",
      "",
      "[di Anna Bianchi][4] [(2)][5]",
    ].join("\n");
    const out = normalizeMarkdown(input);
    expect(out).not.toContain("![Mario Rossi]");
    expect(out).not.toContain("(0)");
    expect(out).toBe(
      ["[di Mario Rossi][1] — Giornalista (4)", "", "[di Anna Bianchi][4] (2)"].join("\n"),
    );
    expect(normalizeMarkdown(out)).toBe(out);
  });

  it("parses plain bylines and dedupes repeated author lists to one compact list", () => {
    const input = [
      "Intro",
      "",
      "di Mario Rossi (0)",
      "",
      "di Mario Rossi (0)",
      "",
      "• di Mario Rossi",
      "• di Anna Bianchi",
      "• di Mario Rossi",
      "",
      "• di Anna Bianchi",
      "• di Carlo Verdi",
      "",
      "Outro",
    ].join("\n");
    const out = normalizeMarkdown(input);
    expect(out).not.toContain("(0)");
    expect((out.match(/di Mario Rossi/g) ?? []).length).toBe(1);
    expect((out.match(/di Anna Bianchi/g) ?? []).length).toBe(1);
    expect((out.match(/di Carlo Verdi/g) ?? []).length).toBe(1);
    expect(out).toContain("- di Anna Bianchi\n- di Carlo Verdi");
    expect(normalizeMarkdown(out)).toBe(out);
  });

  it("reduces a multi-card fixture to compact lists while preserving distinct cards and links", () => {
    const input = [
      "## Sezione",
      "",
      "### [Card uno][1]",
      "",
      "Excerpt distinto del primo articolo con parole sufficienti.",
      "",
      "[Leggi articolo][2]",
      "",
      "[di Rossi][3] [(0)][4]",
      "",
      "### [Card due][5]",
      "",
      "Excerpt distinto del secondo articolo con parole sufficienti.",
      "",
      "[Leggi articolo][6]",
      "",
      "[di Rossi][3] [(8)][7]",
      "",
      "### [Card tre][8]",
      "",
      "Excerpt distinto del terzo articolo con parole sufficienti.",
      "",
      "[Leggi articolo][9]",
      "",
      "[di Bianchi][10] [(3)][11]",
    ].join("\n");
    const out = normalizeMarkdown(input);
    expect(out).not.toContain("Leggi articolo");
    expect(out).not.toContain("(0)");
    expect(out).toContain(
      "- [Card uno][1] — Excerpt distinto del primo articolo con parole sufficienti.",
    );
    expect(out).toContain(
      "- [Card due][5] — Excerpt distinto del secondo articolo con parole sufficienti.",
    );
    expect(out).toContain(
      "- [Card tre][8] — Excerpt distinto del terzo articolo con parole sufficienti.",
    );
    expect((out.match(/\[di Rossi\]\[3\]/g) ?? []).length).toBe(1);
    expect(out).toContain("[di Rossi][3] (8)");
    expect(out).toContain("[di Bianchi][10] (3)");
    expect(normalizeMarkdown(out)).toBe(out);
  });
});
