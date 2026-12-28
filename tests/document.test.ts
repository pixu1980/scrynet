import { describe, expect, it } from "vitest";
import {
  buildDocument,
  findMatches,
  highlight,
  IMAGE_ROWS,
  wrapText,
} from "../src/render/document.js";
import { renderLine, renderLineWithHits, visibleText } from "../src/render/style.js";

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
  });

  it("records the image on its line", () => {
    const imageLine = doc.find((line) => line.style === "image");
    expect(imageLine?.image).toEqual(images[0]);
    expect(imageLine?.text).toBe("[image: pic]");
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
      ["image", "[image: pic]"],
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

describe("buildDocument usability", () => {
  it("drops the trailing Links section", () => {
    const doc = buildDocument("# T\n\nBody\n\n## Links\n[1] https://ex.com/a", 80, []);
    expect(doc.some((line) => line.text.includes("## Links"))).toBe(false);
    expect(doc.some((line) => line.text.includes("https://ex.com/a"))).toBe(false);
  });

  it("filters Medium boilerplate lines", () => {
    const md = [
      "Member-only story",
      "30 min read Dec 15, 2026",
      "--",
      "Read this story for free: [link][1]",
      "Press enter or click to view image in full size",
      "Real paragraph text",
    ].join("\n");
    const doc = buildDocument(md, 80, []);
    const texts = doc.map((line) => line.text).join("\n");
    expect(texts).not.toContain("Member-only story");
    expect(texts).not.toContain("min read");
    expect(texts).not.toContain("Read this story for free");
    expect(texts).not.toContain("Press enter");
    expect(texts).toContain("Real paragraph text");
  });

  it("treats a linked image as a single image row", () => {
    const images = [{ index: 1, alt: "Fareed Khan", url: "https://ex.com/a.png" }];
    const doc = buildDocument("[![Fareed Khan](https://ex.com/a.png)][2]", 80, images);
    const visible = doc.filter((line) => line.text.length > 0);
    expect(visible.map((line) => [line.style, line.text])).toEqual([
      ["image", "[image: Fareed Khan]"],
    ]);
  });

  it("can skip reserved image rows when inline images are unavailable", () => {
    const doc = buildDocument(
      "before\n\n![pic](https://ex.com/i.png)\n\nafter",
      80,
      [{ index: 1, alt: "pic", url: "https://ex.com/i.png" }],
      { imageRows: 0 },
    );
    expect(doc.filter((line) => line.text === "").length).toBeLessThanOrEqual(2);
    expect(doc.some((line) => line.style === "image")).toBe(true);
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

describe("side image layout", () => {
  it("places following text beside an image box and pads the remaining rows", () => {
    const images = [{ index: 1, alt: "pic", url: "https://ex.com/i.png" }];
    const boxes = new Map([["https://ex.com/i.png", { cols: 10, rows: 3 }]]);
    const doc = buildDocument(
      "![pic](https://ex.com/i.png)\n\nHello world text that is long enough\n\nNext paragraph",
      40,
      images,
      { imageBoxes: boxes },
    );
    expect(doc[0]?.style).toBe("image");
    expect(doc[0]?.sideImage).toEqual({ image: images[0], cols: 10, rows: 3 });
    expect(doc[1]?.text.startsWith(`${" ".repeat(12)}Hello`)).toBe(true);
    const joined = doc.map((line) => line.text).join("\n");
    expect(joined).toContain("Next paragraph");
    const imageRows = doc
      .slice(0, 3)
      .every((line) => line.text.length === 0 || line.text.startsWith(" ".repeat(12)));
    expect(imageRows).toBe(true);
  });

  it("wraps side text at the narrower width and continues full width afterwards", () => {
    const images = [{ index: 1, alt: "pic", url: "https://ex.com/i.png" }];
    const boxes = new Map([["https://ex.com/i.png", { cols: 6, rows: 2 }]]);
    const doc = buildDocument(`![pic](https://ex.com/i.png)\n\n${"word ".repeat(12)}`, 30, images, {
      imageBoxes: boxes,
    });
    const sideText = doc[1]?.text ?? "";
    expect(sideText.startsWith(" ".repeat(8))).toBe(true);
    expect(sideText.length).toBeLessThanOrEqual(30);
    const after = doc.slice(2).filter((line) => line.text.length > 0);
    expect(after.some((line) => !line.text.startsWith(" ".repeat(8)))).toBe(true);
  });
});

describe("degraded images and bracket remnants", () => {
  it("collapses zero-row image boxes into a single placeholder line", () => {
    const images = [{ index: 1, alt: "Icona", url: "https://ex.com/i.svg" }];
    const boxes = new Map([["https://ex.com/i.svg", { cols: 0, rows: 0 }]]);
    const doc = buildDocument("![Icona](https://ex.com/i.svg)\n\nDopo", 80, images, {
      imageBoxes: boxes,
    });
    expect(doc.map((line) => line.text)).toEqual(["[image: Icona]", "", "Dopo"]);
  });

  it("drops bracket-only fragments around inline images", () => {
    const images = [{ index: 1, alt: "pic", url: "https://ex.com/i.png" }];
    const boxes = new Map([["https://ex.com/i.png", { cols: 4, rows: 2 }]]);
    const doc = buildDocument("[ ![pic](https://ex.com/i.png) ] Commenti", 80, images, {
      imageBoxes: boxes,
    });
    expect(doc.some((line) => line.text.trim() === "[")).toBe(false);
    expect(doc.some((line) => line.text.includes("Commenti"))).toBe(true);
  });
});

describe("emphasis across wrapped lines", () => {
  it("keeps italic markers balanced across wrapped quote lines and hides them when rendered", () => {
    const markdown = `> *"Prevediamo di completare le mitigazioni pianificate entro la fine del 2027, concentrandoci immediatamente su sistemi e prodotti critici"*.`;
    const doc = buildDocument(markdown, 40, []);
    expect(doc.length).toBeGreaterThan(1);
    // Markers stay in the document under the hood
    expect(doc.some((line) => line.text.includes("*"))).toBe(true);
    for (const line of doc) {
      const rendered = renderLine(line.text, { style: line.style, links: [] });
      expect(rendered).not.toContain("*");
      expect(rendered).toContain("\x1b[3m");
    }
    const plain = doc
      .map((line) => renderLine(line.text, { style: line.style, links: [] }))
      .join("\n");
    expect(plain).not.toContain("*");
  });

  it("rebalances bold spans split across lines", () => {
    const doc = buildDocument("**parola forte molto lunga che va a capo di sicuro**", 20, []);
    expect(doc.length).toBeGreaterThan(1);
    for (const line of doc) {
      const rendered = renderLine(line.text, { style: line.style, links: [] });
      expect(rendered).not.toContain("*");
      expect(rendered).toContain("\x1b[1m");
    }
  });

  it("rebalances inline code spans split across lines", () => {
    const doc = buildDocument("testo `codice lungo che viene spezzato` fine", 18, []);
    expect(doc.length).toBeGreaterThan(1);
    for (const line of doc) {
      const rendered = renderLine(line.text, { style: line.style, links: [] });
      expect(rendered).not.toContain("`");
    }
  });
});

describe("css-tricks style feed rendering", () => {
  it("hides heading markers and list markers when text is indented beside an image", () => {
    const images = [{ index: 1, alt: "pic", url: "https://ex.com/i.png" }];
    const boxes = new Map([["https://ex.com/i.png", { cols: 6, rows: 3 }]]);
    const doc = buildDocument(
      "![pic](https://ex.com/i.png)\n\n### Heading Beside Image\n\n- bullet item",
      60,
      images,
      { imageBoxes: boxes },
    );
    const heading = doc.find((line) => line.style === "heading");
    const bullet = doc.find((line) => line.style === "list");
    expect(heading?.text.trimStart().startsWith("#")).toBe(false);
    const renderedHeading = renderLine(heading?.text ?? "", {
      style: "heading",
      links: [],
    });
    expect(renderedHeading).not.toContain("#");
    expect(renderedHeading).toContain("Heading Beside Image");
    const renderedBullet = renderLine(bullet?.text ?? "", { style: "list", links: [] });
    expect(renderedBullet).not.toContain("- ");
    expect(renderedBullet).toContain("• ");
  });

  it("filters 'Popular this month' and 'Powered by Memberships' noise lines", () => {
    const doc = buildDocument(
      "Popular this month\n\nPowered by Memberships\n\nReal item\n\nJoin Today",
      80,
      [],
    );
    const text = doc.map((line) => line.text).join("\n");
    expect(text).not.toContain("Popular this month");
    expect(text).not.toContain("Powered by Memberships");
    expect(text).not.toContain("Join Today");
    expect(text).toContain("Real item");
  });
});

describe("inline-aware wrapping", () => {
  it("keeps long links balanced across wrapped lines without leaking brackets", () => {
    const links = [
      { index: 1, text: "Crittografia post-quantistica", url: "https://ex.com/crypto" },
    ];
    const md = "[Crittografia post-quantistica: l'IA accelera le analisi][1]";
    const doc = buildDocument(md, 20, [], { imageRows: 0 });
    expect(doc.length).toBeGreaterThan(1);
    for (const line of doc) {
      const rendered = renderLine(line.text, { style: line.style, links });
      const visible = rendered
        .replaceAll("\x1b", "")
        .replace(/\]8;;.*?\\/g, "")
        .replace(/\[[0-9;]*m/g, "");
      expect(visible).not.toContain("[");
      expect(visible).not.toContain("]");
      expect(visible.length).toBeLessThanOrEqual(20);
    }
  });

  it("wraps feed cards as one hanging-indented bullet list", () => {
    const images: never[] = [];
    const md = "- 26 DIC · Telefonia · Titolo lungo della notizia che va a capo sul terminale";
    const doc = buildDocument(md, 30, images, { imageRows: 0 });
    expect(doc.length).toBeGreaterThan(1);
    expect(doc[0]?.text.startsWith("- ")).toBe(true);
    expect(doc[1]?.text.startsWith("  ")).toBe(true);
    const strip = (text: string) => text.replaceAll("\x1b", "").replace(/\[[0-9;]*m/g, "");
    const rendered = doc.map((line) =>
      strip(renderLine(line.text, { style: line.style, links: [] })),
    );
    expect(rendered[0]).toContain("• 26 DIC · Telefonia · Titolo");
    expect(rendered[1]?.trimStart()).not.toContain("•");
  });
});

describe("nested emphasis wrapping", () => {
  const strip = (text: string) =>
    text
      .replaceAll("\x1b", "")
      .replace(/\]8;;.*?\\/g, "")
      .replace(/\[[0-9;]*m/g, "");

  it("renders bold containing italic without leaking markers across wrapped lines", () => {
    const doc = buildDocument("A **bold *ital* end** tail", 12, [], { imageRows: 0 });
    expect(doc.length).toBeGreaterThan(1);
    for (const line of doc) {
      const rendered = strip(renderLine(line.text, { style: line.style, links: [] }));
      expect(rendered).not.toContain("*");
    }
    const visible = doc
      .map((line) => strip(renderLine(line.text, { style: line.style, links: [] })))
      .join(" ");
    expect(visible).toContain("A bold ital end tail");
  });

  it("renders triple emphasis and wraps it in balanced markers", () => {
    const doc = buildDocument("A ***bold italic*** tail", 10, [], { imageRows: 0 });
    for (const line of doc) {
      const rendered = renderLine(line.text, { style: line.style, links: [] });
      expect(strip(rendered)).not.toContain("*");
    }
    const styled = doc.map((line) => renderLine(line.text, { style: line.style, links: [] }));
    expect(styled.some((line) => line.includes("\x1b[1m") && line.includes("\x1b[3m"))).toBe(true);
  });
});

describe("literal asterisks and nested list rendering", () => {
  const strip = (text: string) => text.replaceAll("\x1b", "").replace(/\[[0-9;]*m/g, "");

  it("keeps lone asterisks literal and unstyled", () => {
    for (const md of ["2 * 3 = 6", "5*3=15", "field*"]) {
      const doc = buildDocument(md, 40, [], { imageRows: 0 });
      expect(doc.length).toBe(1);
      const rendered = renderLine(doc[0]?.text ?? "", { style: "text", links: [] });
      expect(strip(rendered)).toBe(md);
      expect(rendered).not.toContain("\x1b[3m");
    }
  });

  it("classifies indented nested list markers and renders bullets", () => {
    const doc = buildDocument("- item\n  - sub\n    - deep", 80, [], { imageRows: 0 });
    expect(doc.map((line) => line.style)).toEqual(["list", "list", "list"]);
    const rendered = doc.map((line) =>
      strip(renderLine(line.text, { style: line.style, links: [] })),
    );
    expect(rendered[0]).toBe("• item");
    expect(rendered[1]).toBe("  • sub");
    expect(rendered[2]).toBe("    • deep");
  });
});

describe("adjacent emphasis in rendered list items", () => {
  const strip = (text: string) => text.replaceAll("\x1b", "").replace(/\[[0-9;]*m/g, "");

  it("renders - **A***B* as styled bullets without literal stars", () => {
    const doc = buildDocument("- **A***B*", 80, [], { imageRows: 0 });
    expect(doc[0]?.style).toBe("list");
    const rendered = renderLine(doc[0]?.text ?? "", { style: "list", links: [] });
    expect(strip(rendered)).toBe("• AB");
    expect(rendered).toContain("\x1b[1mA");
    expect(rendered).toContain("\x1b[3mB");
  });

  it("keeps bold+italic adjacent runs wrapping without literal stars", () => {
    const doc = buildDocument("**A***B* tail **C***D*", 12, [], { imageRows: 0 });
    for (const line of doc) {
      const rendered = renderLine(line.text, { style: "text", links: [] });
      expect(strip(rendered)).not.toContain("*");
    }
  });
});

describe("linked image doc lines", () => {
  it("preserves the link index on the image row", () => {
    const images = [{ index: 1, alt: "Photo", url: "https://ex.com/photo.png" }];
    const doc = buildDocument("[![Photo](https://ex.com/photo.png)][7]", 80, images, {
      imageRows: 0,
    });
    expect(doc[0]?.style).toBe("image");
    expect(doc[0]?.image).toEqual(images[0]);
    expect(doc[0]?.linkIndex).toBe(7);
  });

  it("focuses an image placeholder with bold+reverse when focusedImage is set", () => {
    const rendered = renderLine("[image: Photo]", {
      style: "image",
      links: [],
      focusedImage: true,
    });
    expect(rendered).toContain("\x1b[1;7m");
    expect(rendered).toContain("[image: Photo]");
  });
});

describe("code block lines", () => {
  it("keeps one code doc line per source line without reflowing and hides fences", () => {
    const longLine = `<button class="primary medium circle icon" data-controller="menu">${"x".repeat(30)}</button>`;
    const md = [
      "Before",
      "",
      "```",
      "<button>",
      "  {{icon}}",
      "",
      "\tindented",
      longLine,
      "</button>",
      "```",
      "",
      "After",
    ].join("\n");
    const doc = buildDocument(md, 30, []);
    const codeLines = doc.filter((line) => line.style === "code").map((line) => line.text);
    expect(codeLines).toEqual([
      "<button>",
      "  {{icon}}",
      "",
      "    indented",
      longLine,
      "</button>",
    ]);
    expect(doc.some((line) => line.text.includes("```"))).toBe(false);
    expect(renderLine("  {{icon}}", { style: "code", links: [] })).toContain("  {{icon}}");
  });
});

describe("document tables", () => {
  it("aligns markdown table rows by visible cell width and keeps inline markup", () => {
    const md = [
      "| Name | Link |",
      "| --- | --- |",
      "| **ΔL** | [docs][1] |",
      "| longer | `code` |",
      "After",
    ].join("\n");
    const links = [{ index: 1, text: "docs", url: "https://ex.com/docs" }];
    const doc = buildDocument(md, 12, []);
    const tableLines = doc.filter((line) => line.text.includes("|") || /^-+$/.test(line.text));
    expect(tableLines.map((line) => line.text)).toEqual([
      "| Name   | Link |",
      "-".repeat(17),
      "| **ΔL**     | [docs][1] |",
      "| longer | `code` |",
    ]);
    expect(tableLines.some((line) => line.text.includes("| ---"))).toBe(false);
    const visible = tableLines.map((line) => visibleText(line.text, line.style, links));
    expect(visible).toEqual([
      "| Name   | Link |",
      "-".repeat(17),
      "| ΔL     | docs |",
      "| longer | code |",
    ]);
    const rendered = renderLineWithHits(
      tableLines.find((line) => line.text.includes("[docs][1]"))?.text ?? "",
      { style: "text", links },
    );
    expect(rendered.text).toContain("\x1b[1mΔL\x1b[22m");
    expect(rendered.text).toContain("\x1b]8;;https://ex.com/docs\x1b\\");
  });

  it("keeps independent widths for separate blocks and never wraps long table rows", () => {
    const long = "x".repeat(40);
    const doc = buildDocument(
      `| A | B |\n| 1 | 2 |\n\n| Wide Header | Other |\n| ${long} | y |`,
      20,
      [],
    );
    const rows = doc.filter((line) => line.text.includes("|")).map((line) => line.text);
    expect(rows).toEqual([
      "| A | B |",
      "| 1 | 2 |",
      `| Wide Header${" ".repeat(29)} | Other |`,
      `| ${long} | y     |`,
    ]);
    expect(rows[3]).toContain(long);
  });

  it("handles optional separator rows and missing cells", () => {
    const doc = buildDocument("| Col | Second |\n| --- | :---: |\n| a |\n| bc | d |", 80, []);
    expect(doc.map((line) => line.text)).toEqual([
      "| Col | Second |",
      "-".repeat(16),
      "| a   |        |",
      "| bc  | d      |",
    ]);
  });

  it("renders the human shade example with aligned pipes and header divider", () => {
    const doc = buildDocument(
      "| Shade | Value | ΔL | ΔC | ΔH |\n" +
        "-".repeat(10) +
        "\n| 400 | oklch(68% 0.18 255deg) | | | |",
      80,
      [],
    );
    expect(doc.map((line) => line.text)).toEqual([
      "| Shade | Value                  | ΔL | ΔC | ΔH |",
      "-".repeat(49),
      "| 400   | oklch(68% 0.18 255deg) |    |    |    |",
    ]);
  });

  it("regenerates the divider from visible header width with links and markers", () => {
    const doc = buildDocument(
      `| **Name** | [docs][1] |\n${"-".repeat(40)}\n| **ΔL** | [more][2] |`,
      12,
      [],
    );
    expect(doc.map((line) => line.text)).toEqual([
      "| **Name** | [docs][1] |",
      "-".repeat(15),
      "| **ΔL**   | [more][2] |",
    ]);
    expect(doc.some((line) => line.text.includes("────"))).toBe(false);
  });
});

describe("consecutive side images", () => {
  it("reserves full rows for each image so doc rows never overlap", () => {
    const images = [0, 1, 2, 3].map((index) => ({
      index: index + 1,
      alt: `Photo ${index}`,
      url: `https://ex.com/p${index}.jpeg`,
    }));
    const boxes = new Map(images.map((image) => [image.url, { cols: 25, rows: 7 }] as const));
    const markdown = images
      .map((image, index) => `[![${image.alt}](${image.url})][${index + 1}]`)
      .join("\n");
    const doc = buildDocument(markdown, 80, images, { imageBoxes: boxes });
    const anchors = doc
      .map((line, index) => (line.sideImage === undefined ? -1 : index))
      .filter((index) => index >= 0);
    expect(anchors).toEqual([0, 7, 14, 21]);
    for (const index of anchors) {
      expect(doc[index]?.sideImage?.rows).toBe(7);
    }
    expect(doc).toHaveLength(28);
    for (const line of doc) {
      if (line.sideImage === undefined) {
        expect(line.image).toBeNull();
      }
    }
  });
});

describe("content normalization in buildDocument", () => {
  it("dedupes repeated blocks but keeps lists, tables and distinct links", () => {
    const markdown = [
      "Same paragraph.",
      "",
      "Same paragraph.",
      "",
      "## Heading",
      "",
      "## Heading",
      "",
      "News to go",
      "",
      "News to go",
      "",
      "News to go",
      "",
      "Same [label][1]",
      "",
      "Same [label][2]",
      "",
      "- [same][1]",
      "- [same][1]",
      "",
      "| A | B |",
      "| A | B |",
    ].join("\n");
    const links = [
      { index: 1, text: "same", url: "https://ex.com/a" },
      { index: 2, text: "same", url: "https://ex.com/b" },
    ];
    const doc = buildDocument(markdown, 80, []);
    const texts = doc.map((line) => line.text);
    expect(texts.filter((text) => text === "Same paragraph.")).toHaveLength(1);
    expect(texts.filter((text) => text === "## Heading")).toHaveLength(1);
    expect(texts.some((text) => text.includes("News to go"))).toBe(false);
    expect(texts).toContain("Same [label][1]");
    expect(texts).toContain("Same [label][2]");
    expect(texts.filter((text) => text === "- [same][1]")).toHaveLength(2);
    expect(texts.filter((text) => text === "| A | B |")).toHaveLength(2);
    expect(links).toHaveLength(2);
  });
});

describe("ilfattoquotidiano normalization in buildDocument", () => {
  it("removes CTAs/counters and repeated authors while preserving compact cards and lists", () => {
    const markdown = [
      "### [Card uno][1]",
      "",
      "Excerpt distinto del primo articolo con parole sufficienti.",
      "",
      "[Leggi articolo][2]",
      "",
      "[di Mario Rossi][3] [(0)][4]",
      "",
      "### [Card due][5]",
      "",
      "Excerpt distinto del secondo articolo con parole sufficienti.",
      "",
      "[Leggi articolo][6]",
      "",
      "[di Mario Rossi][3] [(2)][7]",
      "",
      "- [di Anna Bianchi][8]",
      "- [di Anna Bianchi][8]",
    ].join("\n");
    const doc = buildDocument(markdown, 100, []);
    const text = doc.map((line) => line.text).join("\n");
    expect(text).not.toContain("Leggi articolo");
    expect(text).not.toContain("(0)");
    expect((text.match(/di Mario Rossi/g) ?? []).length).toBe(1);
    expect(text).toContain(
      "- [Card uno][1] — Excerpt distinto del primo articolo con parole sufficienti.",
    );
    expect(text).toContain(
      "- [Card due][5] — Excerpt distinto del secondo articolo con parole sufficienti.",
    );
    expect(text).toContain("- [di Anna Bianchi][8]");
  });
});
