import { describe, expect, it } from "vitest";
import type { ExtractedPage } from "../src/extract/readability.js";
import { articleToMarkdown } from "../src/render/markdown.js";
import { normalizeMarkdown } from "../src/render/normalize.js";

const PAGE: ExtractedPage = {
  title: "Test Page",
  html: `
    <article>
      <h1>Heading One</h1>
      <p>Hello <strong>bold</strong> and <em>italic</em> with <a href="https://ex.com/a">a link</a>.</p>
      <ul><li>first</li><li>second</li></ul>
      <ol><li>uno</li><li>due</li></ol>
      <pre><code>const x = 1;</code></pre>
      <blockquote><p>Quoted text</p></blockquote>
      <p><img src="https://ex.com/i.png" alt="pic"></p>
      <hr>
    </article>`,
  text: "filler",
  links: [{ index: 1, text: "a link", url: "https://ex.com/a" }],
  images: [{ index: 1, alt: "pic", url: "https://ex.com/i.png" }],
};

describe("articleToMarkdown", () => {
  const md = articleToMarkdown(PAGE);

  it("renders a level-one title and heading", () => {
    expect(md).toContain("# Test Page");
    expect(md).toContain("# Heading One");
  });

  it("renders inline emphasis, links with reference numbers and images", () => {
    expect(md).toContain("Hello **bold** and *italic* with [a link][1].");
    expect(md).toContain("![pic](https://ex.com/i.png)");
  });

  it("renders lists, code blocks, quotes and rules", () => {
    expect(md).toContain("- first\n- second");
    expect(md).toContain("1. uno\n2. due");
    expect(md).toContain("```\nconst x = 1;\n```");
    expect(md).toContain("> Quoted text");
    expect(md).toContain("---");
  });

  it("appends the numbered link list once", () => {
    expect(md).toContain("[a link][1]");
    expect(md).toContain("## Links\n[1] https://ex.com/a");
    expect(md.split("## Links").length - 1).toBe(1);
    expect(md.split("https://ex.com/a").length - 1).toBe(1);
  });

  it("omits the link list when there are no links", () => {
    const plain = articleToMarkdown({ ...PAGE, links: [], html: "<p>Just text</p>" });
    expect(plain).not.toContain("## Links");
    expect(plain).toContain("# Test Page");
    expect(plain).toContain("Just text");
  });

  it("does not repeat the title when the first heading matches it", () => {
    const out = articleToMarkdown({
      ...PAGE,
      title: "Same Title",
      links: [],
      html: "<h1>Same Title</h1><p>Body text</p>",
    });
    expect(out.split("# Same Title").length - 1).toBe(1);
    expect(out).toContain("Body text");
  });

  it("keeps unknown absolute links inline as standard markdown", () => {
    const out = articleToMarkdown({
      ...PAGE,
      links: [],
      html: '<p>See <a href="https://other.ex/x">other</a></p>',
    });
    expect(out).toContain("[other](https://other.ex/x)");
  });
});

describe("articleToMarkdown anchors and images", () => {
  it("drops fragment anchors to plain text and never leaks markdown syntax", () => {
    const md = articleToMarkdown({
      title: "T",
      html: '<p><a href="#cComments">Commenti</a></p>',
      text: "Commenti",
      links: [],
      images: [],
    });
    expect(md).toContain("Commenti");
    expect(md).not.toContain("#cComments");
    expect(md).not.toContain("](#");
  });

  it("strips svg images and keeps the visible text of fragment image links", () => {
    const md = articleToMarkdown({
      title: "T",
      html: '<p><a href="#cComments"><img src="https://ex.com/icon-comments.svg" alt="Icona dei commenti"> Commenti</a></p>',
      text: "Commenti",
      links: [],
      images: [],
    });
    expect(md).not.toContain(".svg");
    expect(md).not.toContain("![");
    expect(md).toContain("Commenti");
  });

  it("keeps http anchors clickable as reference or inline links", () => {
    const md = articleToMarkdown({
      title: "T",
      html: '<p><a href="https://ex.com/a">uno</a></p>',
      text: "uno",
      links: [{ index: 1, text: "uno", url: "https://ex.com/a" }],
      images: [],
    });
    expect(md).toContain("[uno][1]");
  });
});

describe("feed cards", () => {
  it("drops thumbnail links with headline-length alt text", () => {
    const md = articleToMarkdown({
      title: "T",
      html: `<p><a href="https://ex.com/n"><img src="https://ex.com/t.jpg" alt="${"Titolo lungo del thumbnail che ripete il titolo".repeat(2)}"><span>In evidenza</span></a> <a href="https://ex.com/n">Titolo notizia</a></p>`,
      text: "In evidenza Titolo notizia",
      links: [
        { index: 1, text: "In evidenza", url: "https://ex.com/n" },
        { index: 2, text: "Titolo notizia", url: "https://ex.com/n" },
      ],
      images: [],
    });
    expect(md).not.toContain("![");
    expect(md).toContain("Titolo notizia");
  });

  it("keeps short-alt image links and drops decorative alt-empty images", () => {
    const md = articleToMarkdown({
      title: "T",
      html: '<p><a href="https://ex.com/a"><img src="https://ex.com/a.png" alt="Fareed Khan"></a> <img src="https://ex.com/dec.jpg" alt=""></p>',
      text: "x",
      links: [{ index: 1, text: "Fareed Khan", url: "https://ex.com/a" }],
      images: [],
    });
    expect(md).toContain("![Fareed Khan](https://ex.com/a.png)");
    expect(md).not.toContain("dec.jpg");
  });
});

describe("feed metadata and time elements", () => {
  it("cleans 'Article on <date>' to just the date", () => {
    const md = articleToMarkdown({
      title: "T",
      html: '<p><time datetime="2026-11-18"><strong>Article</strong> on Nov 18, 2026</time></p><h3>Post title</h3>',
      text: "Nov 18, 2026 Post title",
      links: [],
      images: [],
    });
    expect(md).toContain("Nov 18, 2026");
    expect(md).not.toContain("Article on");
    expect(md).toContain("### Post title");
  });
});

describe("compact feed list items", () => {
  it("joins metadata and link children on one bullet line", () => {
    const md = articleToMarkdown({
      title: "T",
      html: '<ul><li><time>Article on Nov 18, 2026</time><span>Telefonia</span><a href="https://ex.com/n">Titolo notizia</a></li></ul>',
      text: "Nov 18, 2026 Telefonia Titolo notizia",
      links: [{ index: 1, text: "Titolo notizia", url: "https://ex.com/n" }],
      images: [],
    });
    expect(md).toContain("- Nov 18, 2026 · Telefonia · [Titolo notizia][1]");
  });

  it("keeps inline prose and emphasis glued naturally inside list items", () => {
    const md = articleToMarkdown({
      title: "T",
      html: "<ul><li>Testo con <strong>grassetto</strong> normale</li></ul>",
      text: "Testo con grassetto normale",
      links: [],
      images: [],
    });
    expect(md).toContain("- Testo con **grassetto** normale");
  });
});

describe("list item block children and metadata joins", () => {
  function mdOf(html: string): string {
    return articleToMarkdown({
      title: "T",
      html,
      text: "x",
      links: [{ index: 1, text: "Titolo", url: "https://ex.com/t" }],
      images: [],
    });
  }

  it("keeps the bullet when a list item holds a paragraph block", () => {
    expect(mdOf("<ul><li><p>Only paragraph</p></li></ul>")).toContain("- Only paragraph");
  });

  it("keeps inline and block children in source order under the bullet", () => {
    const md = mdOf("<ul><li><p>Para</p>tail</li></ul>");
    expect(md).toContain("- Para\n  tail");
    expect(md.indexOf("Para")).toBeLessThan(md.indexOf("tail"));
    expect(md).not.toContain("- tail");
  });

  it("does not inject separators between adjacent inline emphasis elements", () => {
    const md = mdOf("<ul><li><strong>A</strong><em>B</em></li></ul>");
    expect(md).toContain("- **A***B*");
    expect(md).not.toContain("**A** · *B*");
  });

  it("still joins feed metadata elements with a middle dot", () => {
    const md = mdOf(
      '<ul><li><time>26 DIC</time><span>Telefonia</span><a href="https://ex.com/t">Titolo</a></li></ul>',
    );
    expect(md).toContain("- 26 DIC · Telefonia · [Titolo][1]");
  });

  it("keeps nested list bullets", () => {
    expect(mdOf("<ul><li>item<ul><li>sub</li></ul></li></ul>")).toContain("- item\n  - sub");
  });
});

describe("linked images", () => {
  it("keeps the link reference for an image-only anchor so it can be focused", () => {
    const md = articleToMarkdown({
      title: "T",
      html: '<p><a href="https://ex.com/photo-page"><img src="https://ex.com/photo.png" alt="Photo"></a></p>',
      text: "Photo",
      links: [{ index: 1, text: "Photo", url: "https://ex.com/photo-page" }],
      images: [],
    });
    expect(md).toContain("[![Photo](https://ex.com/photo.png)][1]");
  });
});

describe("multiline pre code", () => {
  it("keeps line breaks, blank lines, indentation and tabs while stripping controls", () => {
    const md = articleToMarkdown({
      title: "T",
      html: "<pre><code>line 1\r\n  line 2\n\n\tline 3\x1b\x07\u009b</code></pre>",
      text: "x",
      links: [],
      images: [],
    });
    expect(md).toContain("```\nline 1\n  line 2\n\n\tline 3\n```");
    expect(md).not.toContain("\x1b");
    expect(md).not.toContain("\x07");
  });
});

describe("aligned pipe tables", () => {
  it("aligns each column to its longest content with one-space padding", () => {
    const md = articleToMarkdown({
      title: "T",
      html: `<table>
        <tr><th>Shade</th><th>Value</th><th>ΔL</th><th>ΔC</th><th>ΔH</th></tr>
        <tr><td>400</td><td>oklch(68% 0.18 255deg)</td><td></td><td></td><td></td></tr>
      </table>`,
      text: "Shade Value 400",
      links: [],
      images: [],
    });
    expect(md).toContain(
      `| Shade | Value                  | ΔL | ΔC | ΔH |\n${"-".repeat(49)}\n| 400   | oklch(68% 0.18 255deg) |    |    |    |`,
    );
  });

  it("uses independent widths per table and pads missing cells", () => {
    const md = articleToMarkdown({
      title: "T",
      html: `<table>
          <tr><th>A</th><th>Long Header</th></tr>
          <tr><td>x</td><td>y</td></tr>
        </table>
        <table>
          <tr><th>First</th><th>B</th><th>Third</th></tr>
          <tr><td>1</td></tr>
          <tr><td>2345</td><td>z</td></tr>
        </table>`,
      text: "tables",
      links: [],
      images: [],
    });
    expect(md).toContain(`| A | Long Header |\n${"-".repeat(19)}\n| x | y           |`);
    expect(md).toContain(
      `| First | B | Third |\n${"-".repeat(21)}\n| 1     |   |       |\n| 2345  | z |       |`,
    );
  });

  it("adds no dashed divider for tables without th or thead", () => {
    const md = articleToMarkdown({
      title: "T",
      html: `<table>
        <tr><td>plain</td><td>x</td></tr>
        <tr><td>y</td><td>longer</td></tr>
      </table>`,
      text: "plain y",
      links: [],
      images: [],
    });
    expect(md).toContain("| plain | x      |\n| y     | longer |");
    expect(md.split("\n").some((line) => /^-+$/.test(line))).toBe(false);
  });

  it("treats thead rows as headers too", () => {
    const md = articleToMarkdown({
      title: "T",
      html: "<table><thead><tr><td>Head</td><td>Two</td></tr></thead><tbody><tr><td>a</td><td>b</td></tr></tbody></table>",
      text: "Head Two",
      links: [],
      images: [],
    });
    expect(md).toContain(`| Head | Two |\n${"-".repeat(14)}\n| a    | b   |`);
  });
});

describe("normalization in articleToMarkdown", () => {
  it("drops repeated card eyebrow labels and duplicate blocks while keeping links", () => {
    const cards = Array.from(
      { length: 4 },
      () =>
        `<article class="art-video"><div class="light-up">News to go</div><div class="title"></div></article>`,
    ).join("");
    const md = articleToMarkdown({
      title: "Home",
      html: `<article><h1>Home</h1><p>Same repeated paragraph that has enough words to stay prose.</p><p>Same repeated paragraph that has enough words to stay prose.</p></article>${cards}<p><a href="https://ex.com/one">Read</a> <a href="https://ex.com/two">Read</a></p>`,
      text: "Home Same",
      links: [
        { index: 1, text: "Read", url: "https://ex.com/one" },
        { index: 2, text: "Read", url: "https://ex.com/two" },
      ],
      images: [],
    });
    expect(md).not.toContain("News to go");
    expect((md.match(/Same repeated paragraph/g) ?? []).length).toBe(1);
    expect(md).toContain("[Read][1]");
    expect(md).toContain("[Read][2]");
    expect(md).toContain("[1] https://ex.com/one");
    expect(md).toContain("[2] https://ex.com/two");
  });
});

describe("ilfattoquotidiano card and author normalization", () => {
  it("produces compact card lists, unique authors and removes CTA/counters", () => {
    const html = `<h1>Il Fatto</h1>
      <article><h3><a href="https://ex.com/c1">Card uno</a></h3>
        <p>Excerpt distinto del primo articolo con parole sufficienti.</p>
        <a href="https://ex.com/c1">Leggi articolo</a>
        <div><a href="https://ex.com/autori/mario">di Mario Rossi</a> <a href="https://ex.com/c1#comments">(0)</a></div>
      </article>
      <article><h3><a href="https://ex.com/c2">Card due</a></h3>
        <p>Excerpt distinto del secondo articolo con parole sufficienti.</p>
        <a href="https://ex.com/c2">Leggi articolo</a>
        <div><a href="https://ex.com/autori/mario">di Mario Rossi</a> <a href="https://ex.com/c2#comments">(5)</a></div>
      </article>
      <div><img src="https://ex.com/autori/mario.jpg" alt="Mario Rossi"><a href="https://ex.com/autori/mario">di Mario Rossi</a>
        <p>Giornalista</p><a href="https://ex.com/autori/mario#c">(0)</a></div>
      <ul>
        <li><a href="https://ex.com/autori/anna">di Anna Bianchi</a></li>
        <li><a href="https://ex.com/autori/anna">di Anna Bianchi</a></li>
        <li><a href="https://ex.com/autori/carlo">di Carlo Verdi</a></li>
      </ul>`;
    const links = [
      { index: 1, text: "Card uno", url: "https://ex.com/c1" },
      { index: 2, text: "Card due", url: "https://ex.com/c2" },
      { index: 3, text: "di Mario Rossi", url: "https://ex.com/autori/mario" },
      { index: 4, text: "di Anna Bianchi", url: "https://ex.com/autori/anna" },
      { index: 5, text: "di Carlo Verdi", url: "https://ex.com/autori/carlo" },
      { index: 6, text: "(0)", url: "https://ex.com/c1#comments" },
      { index: 7, text: "(5)", url: "https://ex.com/c2#comments" },
      { index: 8, text: "Leggi articolo", url: "https://ex.com/c1" },
      { index: 9, text: "Leggi articolo", url: "https://ex.com/c2" },
      { index: 10, text: "(0)", url: "https://ex.com/autori/mario#c" },
    ];
    const md = articleToMarkdown({
      title: "Il Fatto",
      html,
      text: "card",
      links,
      images: [],
    });
    expect(md).not.toContain("Leggi articolo");
    expect(md).not.toContain("(0)");
    expect(md).toContain(
      "- [Card uno][8] — Excerpt distinto del primo articolo con parole sufficienti.",
    );
    expect(md).toContain(
      "- [Card due][9] — Excerpt distinto del secondo articolo con parole sufficienti.",
    );
    expect((md.match(/di Mario Rossi/g) ?? []).length).toBe(1);
    expect((md.match(/Giornalista/g) ?? []).length).toBe(1);
    expect(md).toContain("(5)");
    expect((md.match(/di Anna Bianchi/g) ?? []).length).toBe(1);
    expect((md.match(/di Carlo Verdi/g) ?? []).length).toBe(1);
    expect(md).toContain("- [di Anna Bianchi][4]\n- [di Carlo Verdi][5]");
    expect(normalizeMarkdown(md)).toBe(md);
  });
});

describe("custom element block traversal and decorative images", () => {
  it("recurses into custom containers with block descendants and skips JSON payload wrappers", () => {
    const md = articleToMarkdown({
      title: "Custom",
      html: `<div>
        <my-panel><h2>Panel Heading</h2><p>Panel paragraph.</p><ul><li>First item</li><li>Second item</li></ul></my-panel>
        <react-partial><script type="application/json">{"payload":"hidden json"}</script></react-partial>
        <turbo-frame><script type="application/json">{"secret":"hidden secret"}</script><div><p>Visible frame text.</p></div></turbo-frame>
      </div>`,
      text: "",
      links: [],
      images: [],
    });
    expect(md).toContain("## Panel Heading");
    expect(md).toContain("Panel paragraph.");
    expect(md).toContain("- First item\n- Second item");
    expect(md).toContain("Visible frame text.");
    expect(md).not.toContain("hidden json");
    expect(md).not.toContain("hidden secret");
  });

  it("drops avatar and tiny @-icon images while keeping real content images", () => {
    const md = articleToMarkdown({
      title: "Images",
      html: `<p>
        <img class="avatar avatar-user" src="https://avatars.githubusercontent.com/u/1" alt="@Cnkrru" width="40" height="40">
        <img src="https://ex.com/tiny.png" alt="@bot" width="20" height="20">
        <img src="https://ex.com/real.png" alt="Real photo" width="400" height="300">
      </p>`,
      text: "",
      links: [],
      images: [],
    });
    expect(md).not.toContain("@Cnkrru");
    expect(md).not.toContain("@bot");
    expect(md).toContain("![Real photo](https://ex.com/real.png)");
  });
});
