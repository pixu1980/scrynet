import { writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { TwebConfig } from "../config/config.js";
import type { PageImage, PageLink } from "../extract/readability.js";
import { fetchImage } from "../fetch/image.js";
import { type LoadedPage, loadPage } from "../fetch/pipeline.js";
import { sanitizeUrl } from "../fetch/url.js";
import { buildDocument, type DocLine, findMatches, IMAGE_ROWS } from "../render/document.js";
import { type ImageProtocol, imageEscape, wrapTmuxPassthrough } from "../render/images.js";
import { articleToMarkdown } from "../render/markdown.js";
import { type LinkHit, renderLineWithHits } from "../render/style.js";
import {
  appendHistory,
  type Bookmark,
  type HistoryEntry,
  loadBookmarks,
  loadHistory,
  saveBookmarks,
  saveHistory,
  saveSession,
  toggleBookmark,
} from "../state/state.js";
import type { Key, MouseKey } from "./keys.js";
import { parseKeys } from "./keys.js";

export type AppMode = "normal" | "address" | "search" | "bookmarks" | "help";

export interface ScreenRow {
  readonly text: string;
  readonly image: string | null;
}

export interface TabView {
  readonly url: string;
  readonly title: string;
  readonly markdown: string;
  readonly doc: readonly DocLine[];
  readonly scroll: number;
  readonly search: string;
  readonly matches: readonly number[];
  readonly matchIndex: number;
  readonly links: readonly PageLink[];
  readonly images: readonly PageImage[];
}

interface Tab {
  url: string;
  title: string;
  markdown: string;
  doc: DocLine[];
  scroll: number;
  search: string;
  matches: number[];
  matchIndex: number;
  links: PageLink[];
  images: PageImage[];
  history: string[];
  historyIndex: number;
}

export interface AppOptions {
  readonly config: TwebConfig;
  readonly env?: NodeJS.ProcessEnv;
  readonly home?: string;
  readonly width?: number;
  readonly height?: number;
  readonly loadPageImpl?: (url: string, config: TwebConfig) => Promise<LoadedPage>;
  readonly fetchImageImpl?: (url: string, config: TwebConfig) => Promise<Uint8Array>;
  readonly protocol?: ImageProtocol;
  readonly now?: () => number;
  readonly writeExport?: (markdown: string, title: string) => string;
}

const HELP_LINES = [
  "tweb help — press any key to close",
  "",
  "o            open URL",
  "/            search in page (Enter confirm, n/N next/prev)",
  "j/k d/u g/G  scroll line / page / top / bottom",
  "b/f          back / forward",
  "m            toggle bookmark",
  "v            bookmarks list",
  "E            export markdown to file",
  "t w ] [      new tab / close tab / next tab / prev tab",
  "1-9          follow numbered link",
  "q            quit",
];

function blankTab(): Tab {
  return {
    url: "",
    title: "",
    markdown: "",
    doc: [],
    scroll: 0,
    search: "",
    matches: [],
    matchIndex: 0,
    links: [],
    images: [],
    history: [],
    historyIndex: -1,
  };
}

function truncate(text: string, width: number): string {
  return text.length > width ? text.slice(0, width) : text;
}

function defaultWriteExport(markdown: string, title: string): string {
  const slug =
    title
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "") || "page";
  const file = join(process.cwd(), `${slug}.md`);
  writeFileSync(file, markdown);
  return file;
}

/** Terminal browser state machine: tabs, history, search, bookmarks, rendering. */
export class App {
  private readonly config: TwebConfig;
  private readonly env: NodeJS.ProcessEnv;
  private readonly home: string;
  private width: number;
  private height: number;
  private readonly loadPageImpl: (url: string, config: TwebConfig) => Promise<LoadedPage>;
  private readonly fetchImageImpl: (url: string, config: TwebConfig) => Promise<Uint8Array>;
  private readonly protocolValue: ImageProtocol;
  private readonly now: () => number;
  private readonly writeExport: (markdown: string, title: string) => string;

  private readonly tabList: Tab[] = [blankTab()];
  private activeTabIndex = 0;
  private modeValue: AppMode = "normal";
  private inputValue = "";
  private message = "";
  private quitFlag = false;
  private pending: Promise<void> = Promise.resolve();
  private bookmarks: Bookmark[];
  private historyEntries: HistoryEntry[];
  private readonly imageEscapes = new Map<string, string | null>();
  private readonly linkHits = new Map<number, readonly LinkHit[]>();

  constructor(options: AppOptions) {
    this.config = options.config;
    this.env = options.env ?? process.env;
    this.home = options.home ?? homedir();
    this.width = Math.max(20, options.width ?? 80);
    this.height = Math.max(4, options.height ?? 24);
    this.loadPageImpl = options.loadPageImpl ?? ((url, config) => loadPage(url, config));
    this.fetchImageImpl = options.fetchImageImpl ?? ((url, config) => fetchImage(url, config));
    this.protocolValue = options.protocol ?? "none";
    this.now = options.now ?? Date.now;
    this.writeExport = options.writeExport ?? defaultWriteExport;
    this.bookmarks = loadBookmarks(this.env, this.home);
    this.historyEntries = loadHistory(this.env, this.home);
  }

  get mode(): AppMode {
    return this.modeValue;
  }

  get input(): string {
    return this.inputValue;
  }

  get status(): string {
    return this.modeValue === "search" ? `/ ${this.inputValue}` : this.message;
  }

  get quit(): boolean {
    return this.quitFlag;
  }

  get protocol(): ImageProtocol {
    return this.protocolValue;
  }

  /** Reflow every loaded tab to the new terminal size. */
  resize(width: number, height: number): void {
    this.width = Math.max(20, width);
    this.height = Math.max(4, height);
    for (const tab of this.tabList) {
      if (tab.markdown.length > 0) {
        tab.doc = buildDocument(tab.markdown, this.contentWidth(), tab.images);
      }
    }
    this.clampScroll();
  }

  get tabs(): readonly TabView[] {
    return this.tabList;
  }

  get activeTab(): TabView {
    return this.tabList[this.activeTabIndex] ?? blankTab();
  }

  private get tab(): Tab {
    let tab = this.tabList[this.activeTabIndex];
    if (tab === undefined) {
      tab = blankTab();
      this.tabList[this.activeTabIndex] = tab;
    }
    return tab;
  }

  private viewportRows(): number {
    return Math.max(1, this.height - 3);
  }

  /** Reading width: cap long lines so text stays comfortable to read. */
  private contentWidth(): number {
    return Math.max(20, Math.min(this.width, 100));
  }

  private maxScroll(): number {
    return Math.max(0, this.tab.doc.length - this.viewportRows());
  }

  private clampScroll(): void {
    this.tab.scroll = Math.max(0, Math.min(this.tab.scroll, this.maxScroll()));
  }

  private scrollBy(delta: number): void {
    this.tab.scroll += delta;
    this.clampScroll();
  }

  private enqueue(task: () => Promise<void> | void): void {
    this.pending = this.pending.then(task).catch((error: unknown) => {
      const reason = error instanceof Error ? error.message : String(error);
      this.message = `Error: ${reason}`;
    });
  }

  /** Wait for queued navigation actions (tests and the terminal loop). */
  async settle(): Promise<void> {
    await this.pending;
  }

  private persistSession(): void {
    const urls = this.tabList.map((tab) => tab.url).filter((url) => url.length > 0);
    saveSession({ tabs: urls, active: this.activeTabIndex }, this.env, this.home);
  }

  private async navigate(
    rawUrl: string,
    options: { push: boolean; historyIndex?: number },
  ): Promise<void> {
    const tab = this.tab;
    let normalized: string;
    try {
      normalized = sanitizeUrl(rawUrl, this.config.trackingParams);
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      this.message = `Error: ${reason}`;
      return;
    }
    let loaded: LoadedPage;
    try {
      loaded = await this.loadPageImpl(normalized, this.config);
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      this.message = `Error: ${reason}`;
      return;
    }
    const markdown = articleToMarkdown(loaded.article);
    const doc = buildDocument(markdown, this.contentWidth(), loaded.article.images);
    tab.url = loaded.url;
    tab.title = loaded.article.title;
    tab.markdown = markdown;
    tab.doc = doc;
    tab.scroll = 0;
    tab.search = "";
    tab.matches = [];
    tab.matchIndex = 0;
    tab.links = [...loaded.article.links];
    tab.images = [...loaded.article.images];

    if (options.historyIndex !== undefined) {
      tab.historyIndex = options.historyIndex;
    } else if (options.push) {
      tab.history = tab.history.slice(0, tab.historyIndex + 1);
      tab.history.push(loaded.url);
      tab.historyIndex = tab.history.length - 1;
    } else if (tab.historyIndex >= 0) {
      tab.history[tab.historyIndex] = loaded.url;
    } else {
      tab.history.push(loaded.url);
      tab.historyIndex = tab.history.length - 1;
    }

    this.message =
      loaded.warning ?? (loaded.usedHeadless ? "Rendered with headless fallback." : "");
    this.historyEntries = appendHistory(this.historyEntries, {
      url: loaded.url,
      title: tab.title,
      visitedAt: this.now(),
    });
    saveHistory(this.historyEntries, this.env, this.home);
    this.persistSession();
  }

  /** Load a URL in the active tab, pushing a new history entry. */
  async openUrl(rawUrl: string): Promise<void> {
    await this.navigate(rawUrl, { push: true });
  }

  private async goHistory(delta: number): Promise<void> {
    const tab = this.tab;
    const target = tab.historyIndex + delta;
    const url = tab.history[target];
    if (url === undefined) {
      return;
    }
    await this.navigate(url, { push: false, historyIndex: target });
  }

  private applySearch(query: string): void {
    const tab = this.tab;
    tab.search = query;
    tab.matches = findMatches(tab.doc, query);
    tab.matchIndex = 0;
    this.scrollToCurrentMatch();
  }

  private scrollToCurrentMatch(): void {
    const tab = this.tab;
    const line = tab.matches[tab.matchIndex];
    if (line === undefined) {
      return;
    }
    const viewport = this.viewportRows();
    if (line < tab.scroll) {
      tab.scroll = line;
    } else if (line >= tab.scroll + viewport) {
      tab.scroll = line - viewport + 1;
    }
    this.clampScroll();
  }

  private moveMatch(delta: number): void {
    const tab = this.tab;
    if (tab.matches.length === 0) {
      return;
    }
    tab.matchIndex = (tab.matchIndex + delta + tab.matches.length) % tab.matches.length;
    this.scrollToCurrentMatch();
  }

  private toggleBookmarkCurrent(): void {
    const tab = this.tab;
    if (tab.url.length === 0) {
      return;
    }
    const had = this.bookmarks.some((bookmark) => bookmark.url === tab.url);
    this.bookmarks = toggleBookmark(this.bookmarks, { url: tab.url, title: tab.title });
    saveBookmarks(this.bookmarks, this.env, this.home);
    this.message = had ? `Bookmark removed: ${tab.url}` : `Bookmarked: ${tab.url}`;
  }

  private newTab(): void {
    this.tabList.push(blankTab());
    this.activeTabIndex = this.tabList.length - 1;
    this.modeValue = "address";
    this.inputValue = "";
    this.message = "";
    this.persistSession();
  }

  private closeTab(): void {
    if (this.tabList.length === 1) {
      this.tabList[0] = blankTab();
      this.activeTabIndex = 0;
    } else {
      this.tabList.splice(this.activeTabIndex, 1);
      this.activeTabIndex = Math.min(this.activeTabIndex, this.tabList.length - 1);
    }
    this.modeValue = "normal";
    this.message = "";
    this.persistSession();
  }

  private switchTab(delta: number): void {
    const count = this.tabList.length;
    this.activeTabIndex = (this.activeTabIndex + delta + count) % count;
    this.modeValue = "normal";
    this.message = "";
  }

  private exportCurrent(): void {
    const tab = this.tab;
    if (tab.markdown.length === 0) {
      this.message = "Nothing to export";
      return;
    }
    const path = this.writeExport(tab.markdown, tab.title);
    this.message = `Saved ${path}`;
  }

  private followLink(index: number): void {
    const link = this.tab.links.find((candidate) => candidate.index === index);
    if (link === undefined) {
      this.message = `No link ${index} on this page`;
      return;
    }
    this.enqueue(() => this.navigate(link.url, { push: true }));
  }

  private handleAddressKey(key: Key): void {
    if (key.name === "esc") {
      this.modeValue = "normal";
      this.inputValue = "";
      return;
    }
    if (key.name === "enter") {
      const value = this.inputValue;
      this.inputValue = "";
      this.modeValue = "normal";
      if (value.trim().length > 0) {
        this.enqueue(() => this.navigate(value, { push: true }));
      }
      return;
    }
    if (key.name === "backspace") {
      this.inputValue = this.inputValue.slice(0, -1);
      return;
    }
    if (key.name === "char") {
      this.inputValue += key.char;
    }
  }

  private handleSearchKey(key: Key): void {
    if (key.name === "esc") {
      this.modeValue = "normal";
      this.inputValue = "";
      this.tab.search = "";
      this.tab.matches = [];
      this.tab.matchIndex = 0;
      return;
    }
    if (key.name === "enter") {
      const query = this.inputValue;
      this.inputValue = "";
      this.modeValue = "normal";
      this.applySearch(query);
      return;
    }
    if (key.name === "backspace") {
      this.inputValue = this.inputValue.slice(0, -1);
      return;
    }
    if (key.name === "char") {
      this.inputValue += key.char;
    }
  }

  private handleBookmarksKey(key: Key): void {
    if (key.name === "esc") {
      this.modeValue = "normal";
      return;
    }
    if (key.name === "char" && /^[1-9]$/.test(key.char)) {
      const bookmark = this.bookmarks[Number(key.char) - 1];
      this.modeValue = "normal";
      if (bookmark !== undefined) {
        this.enqueue(() => this.navigate(bookmark.url, { push: true }));
      }
    }
  }

  private handleNormalKey(key: Key): void {
    const name = key.name;
    if (name === "ctrl-c" || (name === "char" && key.char === "q")) {
      this.quitFlag = true;
      return;
    }
    if (name === "char") {
      const char = key.char;
      if (char === "?") {
        this.modeValue = "help";
        return;
      }
      if (char === "o") {
        this.modeValue = "address";
        this.inputValue = "";
        return;
      }
      if (char === "/") {
        this.modeValue = "search";
        this.inputValue = "";
        return;
      }
      if (char === "v") {
        this.modeValue = "bookmarks";
        return;
      }
      if (char === "j") {
        this.scrollBy(1);
        return;
      }
      if (char === "k") {
        this.scrollBy(-1);
        return;
      }
      if (char === "d") {
        this.scrollBy(this.viewportRows());
        return;
      }
      if (char === "u") {
        this.scrollBy(-this.viewportRows());
        return;
      }
      if (char === "g") {
        this.tab.scroll = 0;
        return;
      }
      if (char === "G") {
        this.tab.scroll = this.maxScroll();
        return;
      }
      if (char === "b") {
        this.enqueue(() => this.goHistory(-1));
        return;
      }
      if (char === "f") {
        this.enqueue(() => this.goHistory(1));
        return;
      }
      if (char === "r") {
        const url = this.tab.url;
        if (url.length > 0) {
          this.enqueue(() => this.navigate(url, { push: false }));
        }
        return;
      }
      if (char === "n") {
        this.moveMatch(1);
        return;
      }
      if (char === "N") {
        this.moveMatch(-1);
        return;
      }
      if (char === "m") {
        this.toggleBookmarkCurrent();
        return;
      }
      if (char === "E") {
        this.exportCurrent();
        return;
      }
      if (char === "t") {
        this.newTab();
        return;
      }
      if (char === "w") {
        this.closeTab();
        return;
      }
      if (char === "]") {
        this.switchTab(1);
        return;
      }
      if (char === "[") {
        this.switchTab(-1);
        return;
      }
      if (/^[1-9]$/.test(char)) {
        this.followLink(Number(char));
        return;
      }
      return;
    }
    if (name === "down") {
      this.scrollBy(1);
    } else if (name === "up") {
      this.scrollBy(-1);
    } else if (name === "page-down") {
      this.scrollBy(this.viewportRows());
    } else if (name === "page-up") {
      this.scrollBy(-this.viewportRows());
    } else if (name === "home") {
      this.tab.scroll = 0;
    } else if (name === "end") {
      this.tab.scroll = this.maxScroll();
    } else if (name === "left") {
      this.enqueue(() => this.goHistory(-1));
    } else if (name === "right") {
      this.enqueue(() => this.goHistory(1));
    } else if (name === "tab") {
      this.switchTab(1);
    } else if (name === "shift-tab") {
      this.switchTab(-1);
    }
  }

  /** Dispatch one parsed key event according to the current mode. */
  handleKey(key: Key): void {
    if (key.name === "mouse") {
      this.handleMouse(key);
      return;
    }
    if (key.name === "ctrl-t") {
      this.newTab();
      return;
    }
    if (key.name === "ctrl-w") {
      this.closeTab();
      return;
    }
    if (this.modeValue === "address") {
      this.handleAddressKey(key);
      return;
    }
    if (this.modeValue === "search") {
      this.handleSearchKey(key);
      return;
    }
    if (this.modeValue === "bookmarks") {
      this.handleBookmarksKey(key);
      return;
    }
    if (this.modeValue === "help") {
      this.modeValue = "normal";
      return;
    }
    this.handleNormalKey(key);
  }

  private handleMouse(event: MouseKey): void {
    if (event.release) {
      return;
    }
    if ((event.button & 64) !== 0) {
      const up = (event.button & 1) === 0;
      this.scrollBy(up ? -3 : 3);
      return;
    }
    if ((event.button & 3) !== 0) {
      return;
    }
    const row = event.y - 1;
    const column = event.x - 1;
    if (row === 0) {
      this.modeValue = "address";
      this.inputValue = this.tab.url;
      return;
    }
    if (this.modeValue !== "normal") {
      return;
    }
    const hits = this.linkHits.get(row);
    if (hits === undefined) {
      return;
    }
    const hit = hits.find((candidate) => column >= candidate.start && column < candidate.end);
    if (hit === undefined) {
      return;
    }
    this.enqueue(() => this.navigate(hit.url, { push: true }));
  }

  /** Parse a raw stdin chunk and dispatch every key in order. */
  handleKeys(chunk: string): void {
    for (const key of parseKeys(chunk)) {
      this.handleKey(key);
      if (this.quitFlag) {
        return;
      }
    }
  }

  /** Download and encode visible images when the terminal supports a protocol. */
  async loadVisibleImages(): Promise<void> {
    if (this.protocolValue === "none") {
      return;
    }
    const tab = this.tab;
    const viewport = this.viewportRows();
    const visible = tab.doc.slice(tab.scroll, tab.scroll + viewport);
    const tmux = (this.env.TMUX ?? "").length > 0;
    for (const line of visible) {
      if (line.image === null) {
        continue;
      }
      const url = line.image.url;
      if (this.imageEscapes.has(url)) {
        continue;
      }
      try {
        const bytes = await this.fetchImageImpl(url, this.config);
        const sequence = imageEscape(this.protocolValue, bytes, this.contentWidth(), IMAGE_ROWS);
        const wrapped = tmux && sequence !== null ? wrapTmuxPassthrough(sequence) : sequence;
        this.imageEscapes.set(url, wrapped);
      } catch {
        this.imageEscapes.set(url, null);
      }
    }
  }

  private addressLine(tab: Tab): string {
    if (this.modeValue === "address") {
      return `> ${this.inputValue}█ [${this.activeTabIndex + 1}/${this.tabList.length}]`;
    }
    const label = tab.url.length > 0 ? tab.url : "about:blank";
    const title = tab.title.length > 0 ? ` — ${tab.title}` : "";
    return ` ${label}${title} [${this.activeTabIndex + 1}/${this.tabList.length}]`;
  }

  private statusLine(): string {
    if (this.modeValue === "search") {
      return `/${this.inputValue}█`;
    }
    if (this.modeValue === "bookmarks") {
      return "bookmarks — 1-9 open, esc close";
    }
    if (this.modeValue === "help") {
      return "help — any key closes";
    }
    if (this.message.length > 0) {
      return this.message;
    }
    return "o open · / search · b/f back/forward · m bookmark · v list · E export · ? help";
  }

  private viewportContent(tab: Tab, firstRow: number): ScreenRow[] {
    const viewport = this.viewportRows();
    if (this.modeValue === "bookmarks") {
      const lines = [
        "Bookmarks (esc to close)",
        "",
        ...this.bookmarks.map(
          (bookmark, index) => `${index + 1}. ${bookmark.title} — ${bookmark.url}`,
        ),
      ];
      return lines.slice(0, viewport).map((text) => ({ text, image: null }));
    }
    if (this.modeValue === "help") {
      return HELP_LINES.slice(0, viewport).map((text) => ({ text, image: null }));
    }
    const activeLine = tab.matches[tab.matchIndex];
    const rows: ScreenRow[] = [];
    for (let i = 0; i < viewport; i += 1) {
      const docIndex = tab.scroll + i;
      const line = tab.doc[docIndex];
      if (line === undefined) {
        rows.push({ text: "", image: null });
        continue;
      }
      if (line.style === "rule") {
        rows.push({
          text: `\x1b[90m${"─".repeat(this.contentWidth())}\x1b[0m`,
          image: null,
        });
        continue;
      }
      const search =
        tab.search.length > 0 ? { query: tab.search, active: docIndex === activeLine } : undefined;
      const styled = renderLineWithHits(line.text, {
        style: line.style,
        links: tab.links,
        ...(search === undefined ? {} : { search }),
      });
      if (styled.hits.length > 0) {
        this.linkHits.set(firstRow + i, styled.hits);
      }
      const screenRow = firstRow + i;
      const fitsAboveStatus =
        line.image !== null && screenRow + IMAGE_ROWS <= Math.max(4, this.height) - 1;
      const image =
        line.image === null || !fitsAboveStatus
          ? null
          : (this.imageEscapes.get(line.image.url) ?? null);
      rows.push({ text: styled.text, image });
    }
    return rows;
  }

  /** Rows of the current screen: address bar, separator, viewport, status bar. */
  render(): ScreenRow[] {
    const tab = this.tab;
    const height = Math.max(4, this.height);
    this.linkHits.clear();
    const rows: ScreenRow[] = [
      { text: truncate(this.addressLine(tab), this.width), image: null },
      { text: "─".repeat(this.width), image: null },
    ];
    rows.push(...this.viewportContent(tab, 2));
    while (rows.length < height - 1) {
      rows.push({ text: "", image: null });
    }
    rows.push({ text: truncate(this.statusLine(), this.width), image: null });
    return rows.slice(0, height);
  }
}
