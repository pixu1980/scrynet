import { describe, expect, it } from "vitest";
import { BUILTIN_BLOCKLIST } from "../src/config/config.js";
import { extractPage } from "../src/extract/readability.js";

const PAGE = `<!doctype html>
<html>
<head>
  <title>Site Title</title>
  <script>window.tracker = 1;</script>
</head>
<body>
  <nav class="site-nav"><a href="/nav">Nav</a></nav>
  <div class="cookie-banner">We use cookies <button>Accept</button></div>
  <article>
    <h1>The Real Article</h1>
    <p>First paragraph with enough words to be considered readable content by the extractor,
    and it keeps going for a while so the readability heuristics pick this up as the main body.</p>
    <p>Second paragraph with a <a href="/relative/path?utm_source=x">relative link</a> and an
    <a href="https://other.example/page">absolute link</a> and a <a href="mailto:a@b.c">mail</a>.</p>
    <p>Another paragraph mentioning sponsors to keep the text reasonably long. Lorem ipsum dolor
    sit amet, consectetur adipiscing elit, sed do eiusmod tempor incididunt ut labore.</p>
    <img src="/img/photo.png" alt="A photo">
    <img src="https://cdn.example/pic.jpg" alt="">
  </article>
  <div class="ad-banner">ADVERT HERE</div>
  <footer>Copyright footer</footer>
</body>
</html>`;

describe("extractPage", () => {
  const page = extractPage(PAGE, "https://site.example/post/1", BUILTIN_BLOCKLIST);

  it("keeps the main content and drops ads, nav, footer and cookie banners", () => {
    expect(page.text).toContain("The Real Article");
    expect(page.text).toContain("Second paragraph");
    expect(page.html).not.toContain("ADVERT HERE");
    expect(page.html).not.toContain("We use cookies");
    expect(page.html).not.toContain("Site nav");
    expect(page.html).not.toContain("Copyright footer");
    expect(page.html).not.toContain("<script");
  });

  it("extracts a title", () => {
    expect(page.title).toBe("The Real Article");
  });

  it("collects only http(s) links with sequential indexes and resolved URLs", () => {
    expect(page.links).toEqual([
      { index: 1, text: "relative link", url: "https://site.example/relative/path?utm_source=x" },
      { index: 2, text: "absolute link", url: "https://other.example/page" },
    ]);
  });

  it("collects images with absolute URLs and alt text", () => {
    expect(page.images).toEqual([
      { index: 1, alt: "A photo", url: "https://site.example/img/photo.png" },
      { index: 2, alt: "", url: "https://cdn.example/pic.jpg" },
    ]);
  });

  it("falls back to readable body content when readability yields nothing", () => {
    const tiny = extractPage(
      "<html><body><p>Hi</p></body></html>",
      "https://mini.example/",
      BUILTIN_BLOCKLIST,
    );
    expect(tiny.text).toContain("Hi");
    expect(tiny.title).toBe("https://mini.example/");
  });

  it("handles empty input without throwing", () => {
    const empty = extractPage("", "https://empty.example/", BUILTIN_BLOCKLIST);
    expect(empty.text).toBe("");
    expect(empty.links).toEqual([]);
    expect(empty.images).toEqual([]);
    expect(empty.title).toBe("https://empty.example/");
  });

  it("absolutizes links and images inside the extracted html", () => {
    expect(page.html).toContain("https://site.example/relative/path?utm_source=x");
    expect(page.html).toContain("https://site.example/img/photo.png");
  });

  it("reuses one link index per unique URL", () => {
    const html = `<html><body><article><p>${"word ".repeat(80)}</p>
      <p><a href="https://a.ex/1">one</a> and <a href="https://a.ex/1">again</a> and
      <a href="https://a.ex/2">two</a></p></article></body></html>`;
    const out = extractPage(html, "https://a.ex/", BUILTIN_BLOCKLIST);
    expect(out.links.map((l) => [l.index, l.url])).toEqual([
      [1, "https://a.ex/1"],
      [2, "https://a.ex/2"],
    ]);
  });
});

describe("pruneBoilerplate", () => {
  it("removes menus, headers, widgets and banners but keeps the article prose", () => {
    const html = `<html><body>
      <div id="header"><div class="logo">Sito</div><ul class="menu"><li>HOME</li><li>HARDWARE</li></ul></div>
      <div class="submenu shadow"><ul class="voci"><li>FOTOGRAFIA</li><li>SOFTWARE</li></ul></div>
      <div class="banner728x90">ADVERT</div>
      <div class="sidebar widget">Widgets</div>
      <div class="news-item"><a href="https://ex.com/n"><img src="/t.jpg" alt=""><span class="titolo">Notizia del giorno</span></a></div>
      <article><header><h1>Titolo Articolo</h1></header>
        <p>${"Paragrafo di contenuto reale del sito, con abbastanza parole per superare il filtro. ".repeat(6)}</p>
      </article>
    </body></html>`;
    const page = extractPage(html, "https://ex.com/", BUILTIN_BLOCKLIST);
    expect(page.text).toContain("Titolo Articolo");
    expect(page.text).toContain("Paragrafo di contenuto reale");
    expect(page.text).not.toContain("HOME");
    expect(page.text).not.toContain("FOTOGRAFIA");
    expect(page.text).not.toContain("ADVERT");
    expect(page.text).not.toContain("Widgets");
  });

  it("keeps a header that holds the article title", () => {
    const page = extractPage(
      "<html><body><header><h1>Titolo</h1></header><p>Testo</p></body></html>",
      "https://ex.com/",
      BUILTIN_BLOCKLIST,
    );
    expect(page.text).toContain("Titolo");
  });
});
