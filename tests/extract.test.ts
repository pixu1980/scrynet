import { parseHTML } from "linkedom";
import { describe, expect, it } from "vitest";
import { BUILTIN_BLOCKLIST } from "../src/config/config.js";
import { extractPage } from "../src/extract/readability.js";
import { pruneBoilerplate } from "../src/extract/strip.js";
import { buildDocument } from "../src/render/document.js";
import { articleToMarkdown } from "../src/render/markdown.js";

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

describe("css-tricks style homepage boilerplate", () => {
  it("prunes author-grid, leaderboard, spon, screen-reader text and hidden overlays", () => {
    const html = `<html><body>
      <div class="author-grid"><h1>CSS-Tricks is a learning community</h1>
        <div class="author-row"><img src="/a.jpg" alt="View all articles by Una Kravets"><a>Una Kravets</a></div></div>
      <div class="leaderboard-wrap">ADVERT</div>
      <div class="spon-card">SPONSORED</div>
      <div class="jetpack-instant-search">SEARCH OVERLAY</div>
      <div class="post-slider"><div class="mini-card-grid">
        <article class="mini-card"><time>Article on Nov 18, 2026</time>
          <h3><a href="https://ex.com/art">When Everything Has Changed, What Do We Do Next?</a></h3>
          <div class="author-row"><a><img alt="" src="/av.jpg"></a><a class="author-name" href="https://ex.com/andy">Andy Bell</a></div>
        </article>
      </div></div>
      <div class="latest-articles"><article class="article-card">
        <a href="https://ex.com/x"><img src="/big.jpg" alt=""><div class="screen-reader-text">Direct link to the article</div></a>
        <div>Real article prose that must survive the pruning pass.</div>
      </article></div>
    </body></html>`;
    const { document } = parseHTML(html);
    pruneBoilerplate(document as unknown as Document);
    const text = (document.documentElement?.textContent ?? "").replace(/\s+/g, " ");
    expect(text).toContain("When Everything Has Changed");
    expect(text).toContain("Andy Bell");
    expect(text).toContain("Real article prose that must survive");
    expect(text).not.toContain("CSS-Tricks is a learning community");
    expect(text).not.toContain("ADVERT");
    expect(text).not.toContain("SPONSORED");
    expect(text).not.toContain("SEARCH OVERLAY");
    expect(text).not.toContain("Direct link to the article");
  });
});

describe("portal listing fallback", () => {
  const newsItems = Array.from(
    { length: 14 },
    (_, i) =>
      `<div class="news-item"><a href="https://ex.com/n${i}">Titolo notizia numero ${i}</a></div>`,
  ).join("");

  it("keeps the whole pruned main container when readability drops most of a listing page", () => {
    const html = `<html><head><title>Portal Test</title></head><body>
      <div id="header"><ul class="menu"><li>HOME</li></ul></div>
      <div id="main">
        <div class="highlight"><div class="card"><a href="https://ex.com/h1">In evidenza uno</a><div>Abstract breve uno</div></div><div class="card"><a href="https://ex.com/h2">In evidenza due</a></div></div>
        <div class="news-list">${newsItems}</div>
      </div>
    </body></html>`;
    const page = extractPage(html, "https://ex.com/", BUILTIN_BLOCKLIST);
    expect(page.title).toBe("Portal Test");
    expect(page.text).toContain("In evidenza uno");
    expect(page.text).toContain("Titolo notizia numero 0");
    expect(page.text).toContain("Titolo notizia numero 13");
    expect(page.links.length).toBeGreaterThanOrEqual(14);
    expect(page.text).not.toContain("HOME");
  });

  it("does not pull in sidebar links on normal article pages", () => {
    const paragraphs = Array.from(
      { length: 6 },
      (_, i) =>
        `<p>Paragrafo di articolo numero ${i} con abbastanza testo per dominare la pagina e convincere l'estrattore a tenere solo questo contenuto principale.</p>`,
    ).join("");
    const sidebar = Array.from({ length: 14 }, (_, i) => `<li>Sidebar item ${i}</li>`).join("");
    const html = `<html><head><title>Articolo</title></head><body>
      <article>${paragraphs}</article>
      <div class="related-links"><ul>${sidebar}</ul></div>
    </body></html>`;
    const page = extractPage(html, "https://ex.com/art", BUILTIN_BLOCKLIST);
    expect(page.text).toContain("Paragrafo di articolo numero 0");
    expect(page.text).not.toContain("Sidebar item");
  });
});

describe("dout.dev-like feed and post extraction", () => {
  const cards = Array.from({ length: 6 }, (_, i) => {
    const post = `/posts/2026-09-0${i + 1}-post-${i}.html`;
    const tag = `/tags/topic-${i % 3}.html`;
    return `<li data-post-feed-item>
      <article data-post-card>
        <header data-post-card-header>
          <p data-post-card-meta><time>September ${i + 1}, 2026</time></p>
          <h3 data-post-card-title><a href="${post}">Feed Post Title ${i}</a></h3>
        </header>
        <p data-post-card-excerpt>Excerpt ${i} with enough words to look like a real article summary paragraph in the feed.</p>
        <footer data-post-card-footer><ul data-post-card-tags><li><a data-tag href="${tag}">topic ${i % 3}</a></li></ul></footer>
      </article>
    </li>`;
  }).join("");
  const doutHome = `<!doctype html><html><head><title>dout.dev</title></head><body>
    <header role="banner" data-site-header>
      <a data-brand href="/">dout.dev</a>
      <nav id="mainmenu"><ul><li><a href="/archive.html">Site Nav Archive</a></li></ul></nav>
    </header>
    <main id="main">
      <section data-hero-disclaimer>
        <h1>Featured Story Heading</h1>
        <p>${"About this space with a long community disclaimer paragraph that should not dominate the listing heuristics. ".repeat(5)}</p>
      </section>
      <section data-popular-topics><p>Popular Topics</p>
        <div data-tag-list><a data-tag href="/tags/css.html">css</a><a data-tag href="/tags/frontend.html">frontend</a>
        <a data-tag href="/tags/accessibility.html">accessibility</a></div>
      </section>
      <section data-post-feed-shell>
        <header data-reveal><p data-eyebrow>Recent Articles</p>
          <section><a data-text-link href="/archive.html">See the full archive</a></section>
        </header>
        <ul data-post-feed>${cards}</ul>
      </section>
    </main>
    <footer>Copyright site footer</footer>
  </body></html>`;

  it("keeps card/feed headers and footer tag links while pruning site chrome", () => {
    const page = extractPage(doutHome, "https://dout.dev/", BUILTIN_BLOCKLIST);
    expect(page.title).toBe("dout.dev");
    expect(page.text).toContain("Recent Articles");
    expect(page.text).toContain("Popular Topics");
    expect(page.text).toContain("Feed Post Title 0");
    expect(page.text).toContain("Feed Post Title 5");
    expect(page.text).not.toContain("Site Nav Archive");
    expect(page.text).not.toContain("Copyright site footer");
    for (let i = 0; i < 6; i += 1) {
      expect(
        page.links.some((link) => link.url.endsWith(`/posts/2026-09-0${i + 1}-post-${i}.html`)),
      ).toBe(true);
      expect(page.links.some((link) => link.url.endsWith(`/tags/topic-${i % 3}.html`))).toBe(true);
    }
    expect(page.links.some((link) => link.url === "https://dout.dev/tags/css.html")).toBe(true);
    expect(page.links.some((link) => link.url === "https://dout.dev/tags/frontend.html")).toBe(
      true,
    );
    expect(page.links.some((link) => link.url === "https://dout.dev/archive.html")).toBe(true);
  });

  it("prunes only site-level headers and keeps content headers with headings or links", () => {
    const html = `<html><body>
      <header class="site-header"><div>Site Brand</div><nav><a href="/nav">Nav</a></nav></header>
      <main>
        <section><header data-post-card-header><h3><a href="/post">Card Header Title</a></h3></header></section>
        <section><header data-reveal><p>Recent Articles</p><a href="/archive.html">Archive</a></header></section>
      </main>
    </body></html>`;
    const { document } = parseHTML(html);
    pruneBoilerplate(document as unknown as Document);
    const text = (document.documentElement?.textContent ?? "").replace(/\s+/g, " ");
    expect(text).toContain("Card Header Title");
    expect(text).toContain("Recent Articles");
    expect(text).toContain("Archive");
    expect(text).not.toContain("Site Brand");
    expect(text).not.toContain("/nav");
  });

  it("uses the meaningful document title instead of a content subheading on post pages", () => {
    const html = `<!doctype html><html><head>
      <title>Classless CSS: Attributes as a Component API</title>
    </head><body>
      <main><article>
        <header><h1>Classless CSS: Attributes as a Component API</h1></header>
        <p>${"Introductory prose that explains the component architecture in enough detail for Readability to keep this article body as the main content. ".repeat(6)}</p>
        <h2>A Class List Is an Unordered Bag of Tokens</h2>
        <p>${"Subheading body paragraph with real content and a link to <a href='/related'>related material</a> for the reader. ".repeat(6)}</p>
      </article></main>
    </body></html>`;
    const page = extractPage(html, "https://dout.dev/posts/classless.html", BUILTIN_BLOCKLIST);
    expect(page.title).toBe("Classless CSS: Attributes as a Component API");
    expect(page.text).toContain("A Class List Is an Unordered Bag of Tokens");
  });
});

describe("multiline code blocks", () => {
  it("preserves pre line breaks, indentation and blank lines through markdown and document", () => {
    const html = `<!doctype html><html><head><title>Code Post</title></head><body>
      <article>
        <h1>Code Post</h1>
        <p>${"Article prose before the example with enough words for Readability. ".repeat(8)}</p>
        <pre><code>&lt;button class="primary"&gt;
  {{icon}}

&lt;/button&gt;\x1b\x07\u009b</code></pre>
        <p>${"Article prose after the example with enough words for Readability. ".repeat(8)}</p>
      </article>
    </body></html>`;
    const page = extractPage(html, "https://ex.com/code", BUILTIN_BLOCKLIST);
    expect(page.html).toContain("\n");
    expect(page.html).not.toContain("\x1b");
    expect(page.html).not.toContain("\x07");
    expect(page.html).not.toContain("\u009b");
    const markdown = articleToMarkdown(page);
    expect(markdown).toContain('```\n<button class="primary">\n  {{icon}}\n\n</button>\n```');
    const doc = buildDocument(markdown, 80, page.images);
    const codeLines = doc.filter((line) => line.style === "code").map((line) => line.text);
    expect(codeLines).toEqual(['<button class="primary">', "  {{icon}}", "", "</button>"]);
    expect(doc.some((line) => line.text.includes("```"))).toBe(false);
  });
});

describe("adnkronos sidebar extraction", () => {
  it("strips label-evidenza badges and renders compact card bullets under one heading", () => {
    const cards = Array.from(
      { length: 5 },
      (_, index) =>
        `<article class="art art-mini"><figure><a href="/news/${index}"><div class="label-evidenza"><span>in Evidenza</span></div><img src="/img/${index}.jpg" alt=""></a></figure><div class="art-main"><header><h6 class="title"><a href="/news/${index}">Card title ${index}</a></h6></header></div></article>`,
    ).join("");
    const html = `<!doctype html><html><head><title>Adn Test</title></head><body>
      <main>
        <article><h1>Main article</h1>
          <p>${"Main prose with enough words for Readability to keep the article body as main content. ".repeat(15)}</p>
          <p><a href="/main-link">Main link</a></p>
        </article>
        <section class="cont-ev-list widget-cursive">
          <header class="title-cursive">
            <div class="occhiello"><span>articoli</span></div>
            <div class="title-channel">in Evidenza</div>
          </header>
          <section class="ev-list"><section class="ev-list-first">${cards}</section></section>
        </section>
      </main>
      <footer>Footer</footer>
    </body></html>`;
    const page = extractPage(html, "https://www.adnkronos.com/speciali/test/", BUILTIN_BLOCKLIST);
    expect(page.html).not.toContain("label-evidenza");
    expect((page.html.match(/in Evidenza/g) ?? []).length).toBeLessThanOrEqual(1);
    for (let index = 0; index < 5; index += 1) {
      expect(
        page.links.some((link) => link.url === `https://www.adnkronos.com/news/${index}`),
      ).toBe(true);
    }
    const markdown = articleToMarkdown(page);
    expect((markdown.match(/in Evidenza/g) ?? []).length).toBe(1);
    expect(markdown).toContain("## in Evidenza");
    expect(markdown).not.toContain("######");
    expect(markdown).not.toContain("in Evidenza][");
    const bullets = markdown.split("\n").filter((line) => line.startsWith("- [Card title"));
    expect(bullets).toEqual([
      "- [Card title 0][2]",
      "- [Card title 1][3]",
      "- [Card title 2][4]",
      "- [Card title 3][5]",
      "- [Card title 4][6]",
    ]);
    for (let index = 0; index < 5; index += 1) {
      expect(markdown).toContain(`[${index + 2}] https://www.adnkronos.com/news/${index}`);
    }
  });
});

describe("reusable content normalization", () => {
  it("removes repeated card eyebrow badges from extraction but keeps distinct card titles and links", () => {
    const cards = Array.from(
      { length: 4 },
      (_, index) =>
        `<article class="art-video"><figure><img src="/thumb/${index}.jpg" alt=""></figure><div class="art-main"><header class="sfondo_oc"><div class="light-up"><span></span> News to go </div><div class="title"></div></header></div></article>`,
    ).join("");
    const titles = Array.from(
      { length: 3 },
      (_, index) =>
        `<article><header><h3><a href="/story/${index}">Story number ${index}</a></h3></header><p>Distinct excerpt number ${index} with enough words for article prose.</p></article>`,
    ).join("");
    const html = `<!doctype html><html><head><title>Adn Home</title></head><body>
      <main><article><h1>Adn Home</h1><p>${"Main editorial content with enough words for Readability extraction. ".repeat(12)}</p></article>
      <section>${cards}</section><section>${titles}</section></main></body></html>`;
    const page = extractPage(html, "https://www.adnkronos.com/", BUILTIN_BLOCKLIST);
    const markdown = articleToMarkdown(page);
    expect((markdown.match(/News to go/gi) ?? []).length).toBe(0);
    expect(markdown).not.toContain("News to go\n\nNews to go");
    for (let index = 0; index < 3; index += 1) {
      expect(markdown).toContain(`Story number ${index}`);
      expect(markdown).toContain(`https://www.adnkronos.com/story/${index}`);
    }
  });
});

describe("GitHub pull request custom elements and avatars", () => {
  const prFixture = `<!doctype html>
<html><head>
  <title>Add zh-CN translation for HTMLVideoElement.height by Cnkrru · Pull Request #41545 · mdn/translated-content · GitHub</title>
</head><body>
  <main id="js-repo-pjax-container">
    <react-partial>
      <script type="application/json">{"props":{"contextRegion":{"crumbs":[{"crumb_type":"organization","label":"mdn"}]}}}</script>
      <div>
        <header class="GlobalNav appHeader__6OmbvL" aria-label="Global navigation menu">
          <nav aria-label="Breadcrumbs"><a href="/mdn">mdn</a><a href="/mdn/translated-content">translated-content</a></nav>
          <h2 class="prc-src-InternalVisuallyHidden-2YaI6">Repository navigation</h2>
          <nav aria-label="Repository"><a href="/mdn/translated-content">Code</a></nav>
        </header>
      </div>
    </react-partial>
    <turbo-frame id="repo-content-turbo-frame">
      <div id="repo-content-pjax-container" class="repository-content">
        <react-app>
          <script type="application/json">{"payload":{"pullRequestsConversationsRoute":{"aliveChannel":"secret","id":"PR_kwDOEw7g688AAAABZtsKLQ"}}}</script>
          <div>
            <div class="prc-PageLayout-Content-xWL-A">
              <h2 class="sr-only">Conversation</h2>
              <nav class="TabNav" aria-label="Pull request navigation">
                <a class="TabNavLink" href="https://github.com/mdn/translated-content/pull/41545">Conversation</a>
                <a class="TabNavLink" href="https://github.com/mdn/translated-content/pull/41545/files">Files changed</a>
              </nav>
              <rails-partial class="d-contents__KzrRnz">
                <div class="js-discussion">
                  <div class="TimelineItem TimelineItem--condensed">
                    <a class="TimelineItem-avatar" href="https://github.com/Cnkrru">
                      <img class="avatar avatar-user" alt="@Cnkrru" width="40" height="40" src="https://avatars.githubusercontent.com/u/233513911?s=80&v=4">
                    </a>
                    <div class="timeline-comment-group">
                      <div class="comment-body markdown-body">
                        <task-lists>
                          <h3>Description</h3>
                          <p>Add a Simplified Chinese translation for the <code>HTMLVideoElement.height</code> property, synced with the current English page.</p>
                          <h3>Motivation</h3>
                          <p>The zh-CN page for this property did not exist yet. This starts the sequential pass over the <code>HTMLVideoElement</code> interface properties.</p>
                          <h3>Additional details</h3>
                          <ul>
                            <li>English source commit: <code>d8a52569d8d465eb626af3d33600c8c638a7a322</code></li>
                            <li>New page: <code>files/zh-cn/web/api/htmlvideoelement/height/index.md</code></li>
                          </ul>
                          <h3>Related issues and pull requests</h3>
                          <p>None.</p>
                        </task-lists>
                      </div>
                    </div>
                  </div>
                  <div class="js-timeline-item">
                    <div class="TimelineItem">
                      <div class="TimelineItem-body">
                        <div class="d-flex">
                          <div class="flex-shrink-0">
                            <a class="d-inline-block" href="https://github.com/Cnkrru">
                              <img class="avatar avatar-user" alt="@Cnkrru" width="20" height="20" src="https://avatars.githubusercontent.com/u/233513911?s=40&v=4">
                            </a>
                          </div>
                          <div class="flex-auto">
                            <a href="https://github.com/Cnkrru">Cnkrru</a> requested a review from a team as a
                            <a href="https://github.com/mdn/translated-content/blob/main/.github/CODEOWNERS">code owner</a>
                            <a href="#event-40535226719"><relative-time>December 24, 2026 05:49</relative-time></a>
                          </div>
                        </div>
                      </div>
                    </div>
                  </div>
                  <div class="js-timeline-item">
                    <div class="TimelineItem">
                      <div class="TimelineItem-body">
                        <a href="https://github.com/apps/github-actions">github-actions</a> Bot added the
                        <a href="https://github.com/mdn/translated-content/issues?q=label%3Al10n-zh">l10n-zh</a> label
                        <a href="#event-1"><relative-time>Dec 24, 2026</relative-time></a>
                      </div>
                    </div>
                  </div>
                </div>
              </rails-partial>
            </div>
          </div>
        </react-app>
      </div>
    </turbo-frame>
  </main>
</body></html>`;

  it("keeps structured PR description and timeline without JSON, chrome or avatar noise", () => {
    const page = extractPage(
      prFixture,
      "https://github.com/mdn/translated-content/pull/41545",
      BUILTIN_BLOCKLIST,
    );
    expect(page.title).toContain("Pull Request #41545");
    expect(page.images).toEqual([]);
    expect(page.html).not.toContain("<script");
    expect(page.html).not.toContain("pullRequestsConversationsRoute");
    expect(page.html).not.toContain("Repository navigation");
    expect(page.html).not.toContain("Conversation");
    expect(page.html).not.toContain("avatars.githubusercontent.com");
    expect(page.links.some((link) => link.url === "https://github.com/Cnkrru")).toBe(true);
    expect(page.links.some((link) => link.url.endsWith("/.github/CODEOWNERS"))).toBe(true);
    expect(page.links.some((link) => link.url.includes("issues?q=label%3Al10n-zh"))).toBe(true);

    const markdown = articleToMarkdown(page);
    expect(markdown).toContain("### Description");
    expect(markdown).toContain("### Motivation");
    expect(markdown).toContain("### Additional details");
    expect(markdown).toContain("### Related issues and pull requests");
    expect(markdown).toContain(
      "Add a Simplified Chinese translation for the `HTMLVideoElement.height` property",
    );
    expect(markdown).toContain(
      "- English source commit: `d8a52569d8d465eb626af3d33600c8c638a7a322`",
    );
    expect(markdown).toContain(
      "- New page: `files/zh-cn/web/api/htmlvideoelement/height/index.md`",
    );
    expect(markdown).toContain("requested a review from a team as a");
    expect(markdown).toContain("Bot added the");
    expect(markdown).toContain("### Description\n\nAdd a Simplified");
    expect(markdown.split("\n").filter((line) => line.trim().length > 0).length).toBeGreaterThan(
      12,
    );
    expect(markdown).not.toContain("pullRequestsConversationsRoute");
    expect(markdown).not.toContain("contextRegion");
    expect(markdown).not.toContain("Repository navigation");
    expect(markdown).not.toContain("Conversation");
    expect(markdown).not.toContain("[image: @Cnkrru]");
    expect(markdown).not.toContain("![@Cnkrru]");
    expect(markdown).not.toContain("avatars.githubusercontent.com");
  });
});
