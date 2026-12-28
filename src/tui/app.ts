import { chmodSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { ScrynetConfig } from "../config/config.js";
import type { PageImage, PageLink } from "../extract/readability.js";
import { fetchImage } from "../fetch/image.js";
import { type LoadedPage, loadPage, type PageSource } from "../fetch/pipeline.js";
import { sanitizeUrl } from "../fetch/url.js";
import {
  buildDocument,
  type DocLine,
  findMatches,
  IMAGE_ROWS,
  type ImageBox,
} from "../render/document.js";
import {
  fitImageToCells,
  type ImageProtocol,
  imageEscape,
  measureImage,
  wrapTmuxPassthrough,
} from "../render/images.js";
import { articleToMarkdown } from "../render/markdown.js";
import { type LinkHit, renderLineWithHits, visibleText } from "../render/style.js";
import { stripControlChars } from "../sanitize.js";
import {
  appendHistory,
  type Bookmark,
  type HistoryEntry,
  loadBookmarks,
  loadHistory,
  type SessionState,
  type SessionTab,
  saveBookmarks,
  saveHistory,
  saveSession,
  toggleBookmark,
} from "../state/state.js";
import type { Key, MouseKey } from "./keys.js";
import { parseKeys } from "./keys.js";

export type AppMode = "normal" | "address" | "search" | "bookmarks" | "help" | "image";

export interface ScreenRow {
  readonly text: string;
  readonly image: string | null;
  readonly col?: number;
  readonly bar?: string;
}

interface ModalState {
  readonly url: string;
  readonly alt: string;
  readonly fit: { readonly cols: number; readonly rows: number } | null;
  readonly escape: string | null;
  readonly failed: boolean;
}

interface ImageHit {
  readonly image: PageImage;
  readonly colStart: number;
  readonly colEnd: number;
}

interface ModalRect {
  readonly row: number;
  readonly col: number;
  readonly rows: number;
  readonly cols: number;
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

interface Position {
  readonly line: number;
  readonly col: number;
}

interface ScreenPoint {
  readonly row: number;
  readonly col: number;
}

interface DocSelection {
  readonly kind: "doc";
  readonly anchor: Position;
  readonly focus: Position;
}

interface ScreenSelection {
  readonly kind: "screen";
  readonly anchor: ScreenPoint;
  readonly focus: ScreenPoint;
  readonly lines: readonly string[];
}

type Selection = DocSelection | ScreenSelection;

interface PressState {
  readonly row: number;
  readonly col: number;
  readonly mode: AppMode;
  readonly docPos: Position | null;
  readonly plainRows: readonly string[];
}

interface TabSnapshot {
  readonly url: string;
  readonly title: string;
  readonly markdown: string;
  readonly links: readonly PageLink[];
  readonly images: readonly PageImage[];
  readonly scroll: number;
  readonly source: PageSource | undefined;
  readonly fromCache: boolean;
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
  source: PageSource | undefined;
  fromCache: boolean;
  focusedLink: number | null;
  history: string[];
  historySnapshots: (TabSnapshot | undefined)[];
  historyIndex: number;
}

export interface AppOptions {
  readonly config: ScrynetConfig;
  readonly clipboard?: (text: string) => void;
  readonly clipboardReader?: () => void;
  readonly env?: NodeJS.ProcessEnv;
  readonly home?: string;
  readonly width?: number;
  readonly height?: number;
  readonly loadPageImpl?: (url: string, config: ScrynetConfig) => Promise<LoadedPage>;
  readonly fetchImageImpl?: (url: string, config: ScrynetConfig) => Promise<Uint8Array>;
  readonly protocol?: ImageProtocol;
  readonly now?: () => number;
  readonly writeExport?: (markdown: string, title: string) => string;
}

const MARGIN = 2;
const MAX_CONTENT_WIDTH = 88;
const NAV_BUTTON_WIDTH = 4;
const NAV_BACK_START = 0;
const NAV_FORWARD_START = NAV_BACK_START + NAV_BUTTON_WIDTH;
const NAV_RELOAD_START = NAV_FORWARD_START + NAV_BUTTON_WIDTH;
const NAV_URL_START = NAV_RELOAD_START + NAV_BUTTON_WIDTH;
const WHEEL_STEP = 1;
const TAB_ROW = 2;
const CONTENT_ROW = 4;
const TAB_PAD_LEFT = 2;
const TAB_PAD_RIGHT = 3;
const TAB_MAX_WIDTH = 28;
const MARQUEE_STEP_MS = 320;
const SPINNER = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];

const HELP_LINES = [
  "scrynet help — press any key to close",
  "[>o<] S C R Y N E T — Browse beyond the pixels.",
  "Judgment day for bloated browsers.",
  "",
  "o            open URL",
  "/            search in page (Enter confirm, n/N next/prev)",
  "j/k d/u g/G  scroll line / page / top / bottom",
  "b/f          back / forward",
  "m            toggle bookmark",
  "v            bookmarks list",
  "E            export markdown to file",
  "Tab/S-Tab    focus next / previous link",
  "Enter        open focused link (or 1-9 numbered link)",
  "t w ] [      new tab / close tab / next tab / prev tab",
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
    source: undefined,
    fromCache: false,
    focusedLink: null,
    history: [],
    historySnapshots: [],
    historyIndex: -1,
  };
}

function lineIndent(indent: string, text: string): string {
  return text.length > 0 ? `${indent}${text}` : "";
}

function truncate(text: string, width: number): string {
  return text.length > width ? text.slice(0, width) : text;
}

function stripAnsiText(text: string): string {
  let out = "";
  let index = 0;
  while (index < text.length) {
    const char = text[index] ?? "";
    if (char === "\x1b") {
      const next = text[index + 1] ?? "";
      if (next === "[") {
        index += 2;
        while (index < text.length) {
          const code = text.charCodeAt(index);
          index += 1;
          if (code >= 0x40 && code <= 0x7e) {
            break;
          }
        }
        continue;
      }
      if (next === "]") {
        index += 2;
        while (index < text.length) {
          const code = text.charCodeAt(index);
          if (code === 0x07) {
            index += 1;
            break;
          }
          if (code === 0x1b && (text[index + 1] ?? "") === "\\") {
            index += 2;
            break;
          }
          index += 1;
        }
        continue;
      }
      index += 2;
      continue;
    }
    out += char;
    index += 1;
  }
  return out;
}

/** Wrap a visible column range of an ANSI string in inverse video. */
function applyInverseRange(text: string, startCol: number, endColExclusive: number): string {
  if (endColExclusive <= startCol) {
    return text;
  }
  let out = "";
  let visible = 0;
  let open = false;
  let index = 0;
  while (index < text.length) {
    const char = text[index] ?? "";
    if (char === "\x1b") {
      const next = text[index + 1] ?? "";
      if (next === "[") {
        let end = index + 2;
        while (end < text.length) {
          const code = text.charCodeAt(end);
          end += 1;
          if (code >= 0x40 && code <= 0x7e) {
            break;
          }
        }
        out += text.slice(index, end);
        index = end;
        continue;
      }
      if (next === "]") {
        let end = index + 2;
        while (end < text.length) {
          const code = text.charCodeAt(end);
          if (code === 0x07) {
            end += 1;
            break;
          }
          if (code === 0x1b && (text[end + 1] ?? "") === "\\") {
            end += 2;
            break;
          }
          end += 1;
        }
        out += text.slice(index, end);
        index = end;
        continue;
      }
      out += text.slice(index, index + 2);
      index += 2;
      continue;
    }
    if (!open && visible === startCol) {
      out += "\x1b[7m";
      open = true;
    }
    if (open && visible === endColExclusive) {
      out += "\x1b[27m";
      open = false;
    }
    out += char;
    visible += 1;
    index += 1;
  }
  if (open) {
    out += "\x1b[27m";
  }
  return out;
}

function trailingIncompleteEscape(text: string): string {
  const idx = text.lastIndexOf("\x1b");
  if (idx < 0) {
    return "";
  }
  const tail = text.slice(idx);
  if (tail.length <= 1) {
    return "";
  }
  if (tail.startsWith("\x1b[200~")) {
    return tail.includes("\x1b[201~") ? "" : tail;
  }
  if (tail.startsWith("\x1b[")) {
    for (let i = 2; i < tail.length; i += 1) {
      const code = tail.charCodeAt(i);
      if (code >= 0x40 && code <= 0x7e) {
        return "";
      }
    }
    return tail;
  }
  if (tail.startsWith("\x1b]")) {
    const bel = tail.includes("\x07");
    const st = tail.includes("\x1b\\");
    return bel || st ? "" : tail;
  }
  if (tail.startsWith("\x1bO")) {
    return tail.length >= 3 ? "" : tail;
  }
  return "";
}

function ansiTruncate(text: string, width: number): string {
  let out = "";
  let visible = 0;
  let index = 0;
  while (index < text.length) {
    const char = text[index] ?? "";
    if (char === "\x1b") {
      const next = text[index + 1] ?? "";
      if (next === "[") {
        let end = index + 2;
        while (end < text.length) {
          const code = text.charCodeAt(end);
          end += 1;
          if (code >= 0x40 && code <= 0x7e) {
            break;
          }
        }
        out += text.slice(index, end);
        index = end;
        continue;
      }
      if (next === "]") {
        let end = index + 2;
        while (end < text.length) {
          const code = text.charCodeAt(end);
          if (code === 0x07) {
            end += 1;
            break;
          }
          if (code === 0x1b && (text[end + 1] ?? "") === "\\") {
            end += 2;
            break;
          }
          end += 1;
        }
        out += text.slice(index, end);
        index = end;
        continue;
      }
      out += text.slice(index, index + 2);
      index += 2;
      continue;
    }
    if (visible >= width) {
      break;
    }
    out += char;
    visible += 1;
    index += 1;
  }
  return out;
}

function defaultWriteExport(markdown: string, title: string): string {
  const slug =
    title
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "") || "page";
  const file = join(process.cwd(), `${slug}.md`);
  writeFileSync(file, markdown, { mode: 0o600 });
  try {
    chmodSync(file, 0o600);
  } catch {
    // Best effort.
  }
  return file;
}

/** Terminal browser state machine: tabs, history, search, bookmarks, rendering. */
export class App {
  private readonly config: ScrynetConfig;
  private readonly env: NodeJS.ProcessEnv;
  private readonly home: string;
  private width: number;
  private height: number;
  private readonly loadPageImpl: (url: string, config: ScrynetConfig) => Promise<LoadedPage>;
  private readonly fetchImageImpl: (url: string, config: ScrynetConfig) => Promise<Uint8Array>;
  private readonly protocolValue: ImageProtocol;
  private readonly now: () => number;
  private readonly writeExport: (markdown: string, title: string) => string;
  private readonly clipboard: (text: string) => void;
  private readonly clipboardReader: () => void;

  private selection: Selection | null = null;
  private press: PressState | null = null;
  private dragging = false;
  private keyBuffer = "";
  private clipboardPending = false;
  private lastPlainRows: readonly string[] = [];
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
  private readonly imageBytes = new Map<string, Uint8Array>();
  private readonly linkHits = new Map<number, readonly LinkHit[]>();
  private readonly imageHits = new Map<number, ImageHit>();
  private tabCells: Array<{
    readonly start: number;
    readonly end: number;
    readonly index: number;
  }> = [];
  private marqueeLabel = "";
  private marqueeInner = 0;
  private marqueeOffset = 0;
  private marqueeAccumulator = 0;
  private marqueeKey = "";
  private hoveredTabIndex: number | null = null;
  private hoveredClose = false;
  private hoveredPlus = false;
  private plusCell: { readonly start: number; readonly end: number } | null = null;
  private readonly imageBoxes = new Map<string, ImageBox>();
  private modal: ModalState | null = null;
  private addressSelectAll = false;
  private lastUrlClick: { readonly time: number; readonly column: number } | null = null;
  private loadingValue = false;
  private loadingUrl = "";
  private spinnerIndex = 0;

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
    this.clipboard = options.clipboard ?? (() => {});
    this.clipboardReader = options.clipboardReader ?? (() => {});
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

  get loading(): boolean {
    return this.loadingValue;
  }

  /** Advance the loading spinner; the terminal calls this while fetching. */
  tickSpinner(): void {
    if (this.loadingValue) {
      this.spinnerIndex = (this.spinnerIndex + 1) % SPINNER.length;
    }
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
        tab.doc = buildDocument(tab.markdown, this.contentWidth(), tab.images, {
          imageRows: this.imageRows(),
          imageBoxes: this.imageBoxes,
        });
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
    return Math.max(1, this.height - 6);
  }

  private imageRows(): number {
    return this.protocolValue === "none" ? 0 : IMAGE_ROWS;
  }

  private sideImageMaxCols(): number {
    return Math.max(8, Math.min(28, Math.floor(this.contentWidth() / 3)));
  }

  /** Reading width: cap long lines so text stays comfortable to read. */
  private contentWidth(): number {
    return Math.max(20, Math.min(this.width - MARGIN * 2 - 1, MAX_CONTENT_WIDTH));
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
    const saved: SessionTab[] = [];
    let active = 0;
    this.tabList.forEach((tab, index) => {
      if (tab.url.length === 0) {
        return;
      }
      if (index === this.activeTabIndex) {
        active = saved.length;
      }
      saved.push({
        url: tab.url,
        title: tab.title,
        history: [...tab.history],
        historyIndex: tab.historyIndex,
        scroll: Math.max(0, tab.scroll),
      });
    });
    saveSession(
      {
        tabs: saved,
        active: Math.max(0, Math.min(active, Math.max(0, saved.length - 1))),
      },
      this.env,
      this.home,
    );
  }

  /** Restore all tabs saved in the session and load the active one. */
  async restoreSession(session: SessionState): Promise<void> {
    if (session.tabs.length === 0) {
      return;
    }
    const restored: Tab[] = session.tabs.map((saved) => {
      const tab = blankTab();
      tab.url = saved.url;
      tab.title = saved.title;
      const history = saved.history.length > 0 ? [...saved.history] : [saved.url];
      tab.history = history;
      tab.historyIndex = Math.max(0, Math.min(saved.historyIndex, history.length - 1));
      tab.historySnapshots = history.map(() => undefined);
      tab.scroll = Math.max(0, saved.scroll);
      return tab;
    });
    this.tabList.splice(0, this.tabList.length, ...restored);
    this.activeTabIndex = Math.max(0, Math.min(session.active, restored.length - 1));
    const active = this.tab;
    if (active.url.length > 0) {
      const savedScroll = active.scroll;
      await this.navigate(active.url, { push: false, historyIndex: active.historyIndex });
      const maxScroll = Math.max(0, this.tab.doc.length - this.viewportRows());
      this.tab.scroll = Math.max(0, Math.min(savedScroll, maxScroll));
    }
    this.persistSession();
  }

  private lazyLoadTab(tab: Tab): void {
    if (tab.markdown.length > 0 || tab.url.length === 0) {
      return;
    }
    const url = tab.url;
    const historyIndex = tab.historyIndex;
    const savedScroll = tab.scroll;
    this.enqueue(async () => {
      if (tab.markdown.length > 0) {
        return;
      }
      await this.navigate(url, { push: false, historyIndex });
      if (this.tab === tab) {
        const maxScroll = Math.max(0, tab.doc.length - this.viewportRows());
        tab.scroll = Math.max(0, Math.min(savedScroll, maxScroll));
      }
    });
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
    this.loadingValue = true;
    this.loadingUrl = normalized;
    let loaded: LoadedPage;
    try {
      loaded = await this.loadPageImpl(normalized, this.config);
    } catch (error) {
      this.loadingValue = false;
      const reason = error instanceof Error ? error.message : String(error);
      this.message = `Error: ${reason}`;
      return;
    }
    this.loadingValue = false;
    const markdown = articleToMarkdown(loaded.article);
    const doc = buildDocument(markdown, this.contentWidth(), loaded.article.images, {
      imageRows: this.imageRows(),
      imageBoxes: this.imageBoxes,
    });
    if (options.push && tab.historyIndex >= 0) {
      const previous = tab.historySnapshots[tab.historyIndex];
      if (previous !== undefined) {
        tab.historySnapshots[tab.historyIndex] = { ...previous, scroll: tab.scroll };
      }
    }
    this.selection = null;
    tab.focusedLink = null;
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
    tab.source = loaded.source;
    tab.fromCache = loaded.fromCache === true;

    const snapshot: TabSnapshot = {
      url: loaded.url,
      title: tab.title,
      markdown,
      links: [...tab.links],
      images: [...tab.images],
      scroll: 0,
      source: tab.source,
      fromCache: tab.fromCache,
    };
    if (options.historyIndex !== undefined) {
      tab.historyIndex = options.historyIndex;
      tab.historySnapshots[tab.historyIndex] = snapshot;
    } else if (options.push) {
      tab.history = tab.history.slice(0, tab.historyIndex + 1);
      tab.historySnapshots = tab.historySnapshots.slice(0, tab.historyIndex + 1);
      tab.history.push(loaded.url);
      tab.historySnapshots.push(snapshot);
      tab.historyIndex = tab.history.length - 1;
    } else if (tab.historyIndex >= 0) {
      tab.history[tab.historyIndex] = loaded.url;
      tab.historySnapshots[tab.historyIndex] = snapshot;
    } else {
      tab.history.push(loaded.url);
      tab.historySnapshots.push(snapshot);
      tab.historyIndex = tab.history.length - 1;
    }

    this.message =
      loaded.warning ??
      (loaded.source === "mirror"
        ? "Loaded via reader mirror"
        : loaded.usedHeadless
          ? "Rendered with headless fallback."
          : "");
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

  private restoreSnapshot(tab: Tab, index: number, snapshot: TabSnapshot): void {
    tab.url = snapshot.url;
    tab.title = snapshot.title;
    tab.markdown = snapshot.markdown;
    tab.links = [...snapshot.links];
    tab.images = [...snapshot.images];
    tab.source = snapshot.source;
    tab.fromCache = snapshot.fromCache;
    tab.doc = buildDocument(snapshot.markdown, this.contentWidth(), snapshot.images, {
      imageRows: this.imageRows(),
      imageBoxes: this.imageBoxes,
    });
    tab.search = "";
    tab.matches = [];
    tab.matchIndex = 0;
    tab.focusedLink = null;
    tab.historyIndex = index;
    const maxScroll = Math.max(0, tab.doc.length - this.viewportRows());
    tab.scroll = Math.max(0, Math.min(snapshot.scroll, maxScroll));
    this.selection = null;
    this.message = "";
    this.loadingValue = false;
  }

  private async goHistory(delta: number): Promise<void> {
    const tab = this.tab;
    const target = tab.historyIndex + delta;
    const url = tab.history[target];
    if (url === undefined) {
      return;
    }
    const current = tab.historySnapshots[tab.historyIndex];
    if (current !== undefined) {
      tab.historySnapshots[tab.historyIndex] = { ...current, scroll: tab.scroll };
    }
    const snapshot = tab.historySnapshots[target];
    if (snapshot !== undefined) {
      this.restoreSnapshot(tab, target, snapshot);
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

  private ensureLineVisible(lineIndex: number): void {
    const tab = this.tab;
    const viewport = this.viewportRows();
    if (lineIndex < tab.scroll) {
      tab.scroll = lineIndex;
    } else if (lineIndex >= tab.scroll + viewport) {
      tab.scroll = lineIndex - viewport + 1;
    }
    this.clampScroll();
  }

  private focusLink(delta: number): void {
    const tab = this.tab;
    const links = tab.links;
    if (links.length === 0) {
      return;
    }
    const current =
      tab.focusedLink === null ? -1 : links.findIndex((link) => link.index === tab.focusedLink);
    const next =
      current < 0
        ? delta > 0
          ? 0
          : links.length - 1
        : (current + delta + links.length) % links.length;
    const link = links[next];
    if (link === undefined) {
      return;
    }
    tab.focusedLink = link.index;
    const marker = `[${link.index}]`;
    const lineIndex = tab.doc.findIndex((line) => line.text.includes(marker));
    if (lineIndex >= 0) {
      this.ensureLineVisible(lineIndex);
    }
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
    this.selection = null;
    this.marqueeOffset = 0;
    this.marqueeAccumulator = 0;
    this.tabList.push(blankTab());
    this.activeTabIndex = this.tabList.length - 1;
    this.modeValue = "address";
    this.inputValue = "";
    this.message = "";
    this.persistSession();
  }

  private activateTab(index: number): void {
    const count = this.tabList.length;
    if (count === 0) {
      return;
    }
    this.activeTabIndex = Math.max(0, Math.min(index, count - 1));
    this.modeValue = "normal";
    this.message = "";
    this.marqueeOffset = 0;
    this.marqueeAccumulator = 0;
    const tab = this.tab;
    this.persistSession();
    this.lazyLoadTab(tab);
  }

  private closeTabIndex(index: number): void {
    if (index < 0 || index >= this.tabList.length) {
      return;
    }
    this.selection = null;
    if (this.tabList.length === 1) {
      this.tabList[0] = blankTab();
      this.activeTabIndex = 0;
    } else {
      this.tabList.splice(index, 1);
      if (index < this.activeTabIndex) {
        this.activeTabIndex -= 1;
      }
      this.activeTabIndex = Math.max(0, Math.min(this.activeTabIndex, this.tabList.length - 1));
    }
    this.hoveredTabIndex = null;
    this.hoveredClose = false;
    this.modeValue = "normal";
    this.message = "";
    this.lazyLoadTab(this.tab);
    this.persistSession();
  }

  private closeTab(): void {
    this.closeTabIndex(this.activeTabIndex);
  }

  private switchTab(delta: number): void {
    const count = this.tabList.length;
    if (count === 0) {
      return;
    }
    this.selection = null;
    this.marqueeOffset = 0;
    this.marqueeAccumulator = 0;
    this.activateTab((this.activeTabIndex + delta + count) % count);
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
      this.addressSelectAll = false;
      return;
    }
    if (key.name === "enter") {
      const value = this.inputValue;
      this.inputValue = "";
      this.addressSelectAll = false;
      this.modeValue = "normal";
      if (value.trim().length > 0) {
        this.enqueue(() => this.navigate(value, { push: true }));
      }
      return;
    }
    if (key.name === "backspace" || key.name === "delete") {
      if (this.addressSelectAll) {
        this.inputValue = "";
        this.addressSelectAll = false;
      } else if (key.name === "backspace") {
        this.inputValue = this.inputValue.slice(0, -1);
      }
      return;
    }
    if (key.name === "char") {
      this.inputValue = this.addressSelectAll ? key.char : `${this.inputValue}${key.char}`;
      this.addressSelectAll = false;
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
    if (name === "ctrl-c") {
      if (this.selectionText().length > 0) {
        this.copySelection();
      } else {
        this.quitFlag = true;
      }
      return;
    }
    if (name === "char" && key.char === "q") {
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
        this.addressSelectAll = false;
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
      if (char === " " || char === "d") {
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
    if (name === "enter") {
      const focused = this.tab.focusedLink;
      if (focused !== null) {
        this.followLink(focused);
      }
    } else if (name === "esc") {
      this.selection = null;
      this.message = "";
    } else if (name === "down") {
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
      this.focusLink(1);
    } else if (name === "shift-tab") {
      this.focusLink(-1);
    }
  }

  /** Dispatch one parsed key event according to the current mode. */
  handleKey(key: Key): void {
    if (key.name === "mouse") {
      this.handleMouse(key);
      return;
    }
    if (key.name === "cmd-c") {
      if (this.selectionText().length > 0) {
        this.copySelection();
      }
      return;
    }
    if (key.name === "ctrl-v" || key.name === "cmd-v") {
      this.requestClipboard();
      return;
    }
    if (key.name === "paste") {
      this.applyPaste(key.text);
      return;
    }
    if (key.name === "clipboard") {
      if (this.clipboardPending) {
        this.clipboardPending = false;
        this.applyPaste(key.text);
      }
      return;
    }
    if (this.modeValue === "image") {
      if (key.name === "ctrl-c") {
        if (this.selectionText().length > 0) {
          this.copySelection();
        } else {
          this.closeImageModal();
        }
        return;
      }
      if (key.name === "esc" || (key.name === "char" && key.char === "q")) {
        this.closeImageModal();
      }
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
    if (key.name === "ctrl-l") {
      this.selection = null;
      this.addressSelectAll = false;
      this.modeValue = "address";
      this.inputValue = this.tab.url;
      return;
    }
    if (key.name === "ctrl-r") {
      const url = this.tab.url;
      if (url.length > 0) {
        this.enqueue(() => this.navigate(url, { push: false }));
      }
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

  private screenToDoc(row: number, col: number): Position | null {
    const tab = this.tab;
    if (tab.doc.length === 0) {
      return null;
    }
    const clampedRow = Math.max(CONTENT_ROW, Math.min(this.height - 3, row));
    const lineIndex = Math.max(
      0,
      Math.min(tab.doc.length - 1, tab.scroll + (clampedRow - CONTENT_ROW)),
    );
    const docLine = tab.doc[lineIndex];
    if (docLine === undefined) {
      return null;
    }
    const length = visibleText(docLine.text, docLine.style, tab.links).length;
    return { line: lineIndex, col: Math.max(0, Math.min(length, col - MARGIN)) };
  }

  private selectionText(): string {
    if (this.selection === null) {
      return "";
    }
    if (this.selection.kind === "screen") {
      const { anchor, focus, lines } = this.selection;
      const swap = anchor.row > focus.row || (anchor.row === focus.row && anchor.col > focus.col);
      const start = swap ? focus : anchor;
      const end = swap ? anchor : focus;
      const out: string[] = [];
      for (let row = start.row; row <= end.row; row += 1) {
        const line = lines[row] ?? "";
        const from = row === start.row ? Math.min(start.col, line.length) : 0;
        const to = row === end.row ? Math.min(end.col + 1, line.length) : line.length;
        out.push(line.slice(from, Math.max(from, to)));
      }
      return out.join("\n");
    }
    const tab = this.tab;
    const anchor = this.selection.anchor;
    const focus = this.selection.focus;
    const swap = anchor.line > focus.line || (anchor.line === focus.line && anchor.col > focus.col);
    const start = swap ? focus : anchor;
    const end = swap ? anchor : focus;
    const lastLine = Math.min(end.line, tab.doc.length - 1);
    const lines: string[] = [];
    for (let line = start.line; line <= lastLine; line += 1) {
      const docLine = tab.doc[line];
      if (docLine === undefined) {
        break;
      }
      const visible = visibleText(docLine.text, docLine.style, tab.links);
      const from = line === start.line ? Math.min(start.col, visible.length) : 0;
      const to = line === end.line ? Math.min(end.col + 1, visible.length) : visible.length;
      lines.push(visible.slice(from, Math.max(from, to)));
    }
    return lines.join("\n");
  }

  private selectionRangeFor(docIndex: number): { start: number; end: number } | undefined {
    if (this.selection === null || this.selection.kind !== "doc") {
      return undefined;
    }
    const anchor = this.selection.anchor;
    const focus = this.selection.focus;
    const swap = anchor.line > focus.line || (anchor.line === focus.line && anchor.col > focus.col);
    const start = swap ? focus : anchor;
    const end = swap ? anchor : focus;
    if (docIndex < start.line || docIndex > end.line) {
      return undefined;
    }
    if (start.line === end.line) {
      return { start: start.col, end: end.col + 1 };
    }
    if (docIndex === start.line) {
      return { start: start.col, end: Number.MAX_SAFE_INTEGER };
    }
    if (docIndex === end.line) {
      return { start: 0, end: end.col + 1 };
    }
    return { start: 0, end: Number.MAX_SAFE_INTEGER };
  }

  private copySelection(): void {
    const text = this.selectionText();
    if (text.length === 0) {
      return;
    }
    this.clipboard(text);
    this.message = `Copied ${text.length} chars`;
  }

  private requestClipboard(): void {
    this.clipboardPending = true;
    this.clipboardReader();
  }

  private applyPaste(raw: string): void {
    const single = raw.replace(/\r\n?/g, " ").replace(/\n/g, " ").replace(/\t/g, " ");
    if (this.modeValue === "address") {
      if (this.addressSelectAll) {
        this.inputValue = single;
        this.addressSelectAll = false;
      } else {
        this.inputValue += single;
      }
      return;
    }
    if (this.modeValue === "search") {
      this.inputValue += single;
    }
  }

  private handleUrlBarClick(column: number): void {
    const now = this.now();
    const last = this.lastUrlClick;
    if (
      last !== null &&
      this.modeValue === "address" &&
      now - last.time <= 500 &&
      Math.abs(column - last.column) <= 2
    ) {
      this.addressSelectAll = true;
      this.lastUrlClick = null;
      return;
    }
    this.modeValue = "address";
    this.inputValue = this.tab.url;
    this.addressSelectAll = false;
    this.lastUrlClick = { time: now, column };
  }

  private clampScreenPoint(row: number, col: number, lines: readonly string[]): ScreenPoint {
    const maxRow = Math.max(0, this.height - 1);
    const clampedRow = Math.max(0, Math.min(maxRow, row));
    const line = lines[clampedRow] ?? "";
    return { row: clampedRow, col: Math.max(0, Math.min(line.length, col)) };
  }

  private handleHover(row: number, column: number): void {
    let hovered: number | null = null;
    let onClose = false;
    let onPlus = false;
    if (row === TAB_ROW && (this.modeValue === "normal" || this.modeValue === "address")) {
      const cell = this.tabCells.find(
        (candidate) => column >= candidate.start && column < candidate.end,
      );
      if (cell !== undefined) {
        hovered = cell.index;
        onClose = column >= cell.end - 3;
      } else if (
        this.plusCell !== null &&
        column >= this.plusCell.start &&
        column < this.plusCell.end
      ) {
        onPlus = true;
      }
    }
    if (
      hovered !== this.hoveredTabIndex ||
      onClose !== this.hoveredClose ||
      onPlus !== this.hoveredPlus
    ) {
      this.hoveredTabIndex = hovered;
      this.hoveredClose = onClose;
      this.hoveredPlus = onPlus;
    }
  }

  private handleMousePress(row: number, column: number): void {
    this.selection = null;
    this.dragging = false;
    const mode = this.modeValue;
    let docPos: Position | null = null;
    if (mode === "normal" && row >= CONTENT_ROW && row <= this.height - 3) {
      docPos = this.screenToDoc(row, column);
    }
    this.press = {
      row,
      col: column,
      mode,
      docPos,
      plainRows: this.lastPlainRows,
    };
  }

  private handleMouseMotion(row: number, column: number): void {
    const press = this.press;
    if (press === null) {
      return;
    }
    if (!this.dragging && press.row === row && press.col === column) {
      return;
    }
    this.dragging = true;
    if (press.docPos !== null && this.modeValue === "normal") {
      const focus = this.screenToDoc(row, column);
      if (focus !== null) {
        this.selection = { kind: "doc", anchor: press.docPos, focus };
      }
      return;
    }
    const anchor = this.clampScreenPoint(press.row, press.col, press.plainRows);
    const focus = this.clampScreenPoint(row, column, press.plainRows);
    this.selection = { kind: "screen", anchor, focus, lines: press.plainRows };
  }

  private clickAction(mode: AppMode, row: number, column: number): void {
    if (mode === "image") {
      if (this.modeValue === "image") {
        this.handleModalClick(row, column);
      }
      return;
    }
    if (mode !== "normal" && mode !== "address") {
      return;
    }
    if (row === TAB_ROW) {
      const cell = this.tabCells.find(
        (candidate) => column >= candidate.start && column < candidate.end,
      );
      if (cell !== undefined) {
        if (this.hoveredTabIndex === cell.index && column >= cell.end - 3) {
          this.closeTabIndex(cell.index);
        } else {
          this.activateTab(cell.index);
        }
        return;
      }
      if (this.plusCell !== null && column >= this.plusCell.start && column < this.plusCell.end) {
        this.newTab();
      }
      return;
    }
    if (row === 0) {
      if (column >= NAV_BACK_START && column < NAV_BACK_START + NAV_BUTTON_WIDTH) {
        this.enqueue(() => this.goHistory(-1));
        return;
      }
      if (column >= NAV_FORWARD_START && column < NAV_FORWARD_START + NAV_BUTTON_WIDTH) {
        this.enqueue(() => this.goHistory(1));
        return;
      }
      if (column >= NAV_RELOAD_START && column < NAV_RELOAD_START + NAV_BUTTON_WIDTH) {
        const url = this.tab.url;
        if (url.length > 0) {
          this.enqueue(() => this.navigate(url, { push: false }));
        }
        return;
      }
      if (column >= NAV_URL_START) {
        this.handleUrlBarClick(column);
      }
      return;
    }
    if (mode !== "normal" || this.modeValue !== "normal") {
      return;
    }
    if (row < CONTENT_ROW || row > this.height - 3) {
      return;
    }
    const imageHit = this.imageHits.get(row);
    if (imageHit !== undefined && column >= imageHit.colStart && column < imageHit.colEnd) {
      this.openImageModal(imageHit.image);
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

  private handleMouseRelease(row: number, column: number): void {
    const press = this.press;
    this.press = null;
    const wasDragging = this.dragging;
    this.dragging = false;
    if (press === null) {
      return;
    }
    if (wasDragging && this.selection !== null) {
      if (this.selection.kind === "doc" && press.docPos !== null && this.modeValue === "normal") {
        const focus = this.screenToDoc(row, column);
        if (focus !== null) {
          this.selection = { kind: "doc", anchor: press.docPos, focus };
        }
      } else if (this.selection.kind === "screen") {
        const focus = this.clampScreenPoint(row, column, this.selection.lines);
        this.selection = { ...this.selection, focus };
      }
      this.copySelection();
      return;
    }
    this.clickAction(press.mode, press.row, press.col);
  }

  private handleModalClick(row: number, column: number): void {
    const rect = this.modalRect();
    if (rect === null) {
      this.closeImageModal();
      return;
    }
    const inside =
      row >= rect.row &&
      row < rect.row + rect.rows &&
      column >= rect.col &&
      column < rect.col + rect.cols;
    if (!inside) {
      this.closeImageModal();
    }
  }

  private modalRect(): ModalRect | null {
    if (this.modal === null || this.modal.fit === null) {
      return null;
    }
    const fit = this.modal.fit;
    const availableRows = Math.max(1, this.height - 2);
    return {
      row: 1 + Math.floor((availableRows - fit.rows) / 2),
      col: Math.floor((this.width - fit.cols) / 2),
      rows: fit.rows,
      cols: fit.cols,
    };
  }

  private buildModalEscape(bytes: Uint8Array): void {
    if (this.modal === null) {
      return;
    }
    let fit: { cols: number; rows: number } | null = null;
    try {
      const size = measureImage(bytes);
      fit = fitImageToCells(size.width, size.height, this.width, Math.max(1, this.height - 2));
    } catch {
      fit = null;
    }
    const sequence =
      fit === null ? null : imageEscape(this.protocolValue, bytes, fit.cols, fit.rows);
    const tmux = (this.env.TMUX ?? "").length > 0;
    const modalEscape = tmux && sequence !== null ? wrapTmuxPassthrough(sequence) : sequence;
    this.modal = {
      ...this.modal,
      fit,
      escape: modalEscape,
      failed: fit === null || sequence === null,
    };
  }

  private openImageModal(image: PageImage): void {
    this.selection = null;
    this.message = "";
    this.modeValue = "image";
    const unsupported = this.protocolValue === "none";
    this.modal = {
      url: image.url,
      alt: image.alt,
      fit: null,
      escape: null,
      failed: unsupported,
    };
    const bytes = this.imageBytes.get(image.url);
    if (bytes !== undefined && !unsupported) {
      this.buildModalEscape(bytes);
    }
  }

  private closeImageModal(): void {
    this.modal = null;
    if (this.modeValue === "image") {
      this.modeValue = "normal";
    }
  }

  private handleMouse(event: MouseKey): void {
    const row = event.y - 1;
    const column = event.x - 1;
    if ((event.button & 64) !== 0) {
      if (!event.release && this.modeValue !== "image" && (event.button & 2) === 0) {
        const up = (event.button & 1) === 0;
        this.scrollBy(up ? -WHEEL_STEP : WHEEL_STEP);
      }
      return;
    }
    if ((event.button & 32) !== 0) {
      if ((event.button & 3) === 3) {
        this.handleHover(row, column);
      } else {
        this.handleMouseMotion(row, column);
      }
      return;
    }
    if ((event.button & 3) !== 0) {
      return;
    }
    if (event.release) {
      this.handleMouseRelease(row, column);
      return;
    }
    this.handleMousePress(row, column);
  }

  /** Parse a raw stdin chunk and dispatch every key in order. */
  handleKeys(chunk: string): void {
    const combined = this.keyBuffer + chunk;
    const tail = trailingIncompleteEscape(combined);
    this.keyBuffer = tail;
    const complete = tail.length > 0 ? combined.slice(0, combined.length - tail.length) : combined;
    for (const key of parseKeys(complete)) {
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
    let boxesAdded = false;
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
        this.imageBytes.set(url, bytes);
        let size: { width: number; height: number } | null = null;
        try {
          size = measureImage(bytes);
        } catch {
          size = null;
        }
        if (size === null || (size.width <= 48 && size.height <= 48)) {
          this.imageBoxes.set(url, { cols: 0, rows: 0 });
          boxesAdded = true;
          this.imageEscapes.set(url, null);
          continue;
        }
        const fit = fitImageToCells(size.width, size.height, this.sideImageMaxCols(), IMAGE_ROWS);
        this.imageBoxes.set(url, fit);
        boxesAdded = true;
        const sequence = imageEscape(this.protocolValue, bytes, fit.cols, fit.rows);
        const wrapped = tmux && sequence !== null ? wrapTmuxPassthrough(sequence) : sequence;
        this.imageEscapes.set(url, wrapped);
      } catch {
        this.imageEscapes.set(url, null);
        this.imageBoxes.set(url, { cols: 0, rows: 0 });
        boxesAdded = true;
      }
    }
    if (boxesAdded && this.tab.markdown.length > 0) {
      this.tab.doc = buildDocument(this.tab.markdown, this.contentWidth(), this.tab.images, {
        imageRows: this.imageRows(),
        imageBoxes: this.imageBoxes,
      });
      this.clampScroll();
    }
    if (
      this.modeValue === "image" &&
      this.modal !== null &&
      this.modal.escape === null &&
      !this.modal.failed
    ) {
      let bytes = this.imageBytes.get(this.modal.url);
      if (bytes === undefined) {
        try {
          bytes = await this.fetchImageImpl(this.modal.url, this.config);
          this.imageBytes.set(this.modal.url, bytes);
        } catch {
          this.modal = { ...this.modal, failed: true };
          return;
        }
      }
      this.buildModalEscape(bytes);
    }
  }

  private marqueeWindow(): string {
    const cycle = `${this.marqueeLabel}${" ".repeat(3)}`;
    if (cycle.length === 0 || this.marqueeInner <= 0) {
      return "";
    }
    const start = this.marqueeOffset % cycle.length;
    return `${cycle}${cycle}`.slice(start, start + this.marqueeInner);
  }

  private syncMarquee(): { label: string; overflow: boolean } {
    const active = this.tabList[this.activeTabIndex];
    if (active === undefined) {
      return { label: "", overflow: false };
    }
    const raw = `${this.activeTabIndex + 1}: ${active.title.length > 0 ? active.title : active.url.length > 0 ? active.url : "New tab"}`;
    const key = `${this.activeTabIndex}:${raw}:${this.marqueeInner}`;
    if (this.marqueeLabel !== raw || this.marqueeKey !== key) {
      this.marqueeLabel = raw;
      this.marqueeKey = key;
      this.marqueeOffset = 0;
      this.marqueeAccumulator = 0;
    }
    const overflow = this.marqueeInner > 0 && raw.length > this.marqueeInner;
    if (!overflow) {
      this.marqueeOffset = 0;
      this.marqueeAccumulator = 0;
    }
    return { label: raw, overflow };
  }

  advanceMarquee(): boolean {
    const { label, overflow } = this.syncMarquee();
    if (!overflow) {
      return false;
    }
    this.marqueeOffset = (this.marqueeOffset + 1) % (label.length + 3);
    return true;
  }

  /** Advance the marquee by elapsed time; returns true when the offset moved. */
  tickMarquee(elapsedMs: number): boolean {
    const { label, overflow } = this.syncMarquee();
    if (!overflow) {
      return false;
    }
    this.marqueeAccumulator += elapsedMs;
    let moved = false;
    while (this.marqueeAccumulator >= MARQUEE_STEP_MS) {
      this.marqueeAccumulator -= MARQUEE_STEP_MS;
      this.marqueeOffset = (this.marqueeOffset + 1) % (label.length + 3);
      moved = true;
    }
    return moved;
  }

  private renderTabBar(): string {
    const count = this.tabList.length;
    this.tabCells = [];
    this.plusCell = null;
    if (count === 0) {
      return "";
    }
    const PLUS_WIDTH = 5;
    const separator = 1;
    const tabsArea = Math.max(6, this.width - PLUS_WIDTH - 1);
    let cellWidth = Math.min(
      TAB_MAX_WIDTH,
      Math.max(12, Math.floor((tabsArea - (count - 1) * separator) / count) - 1),
    );
    const inner = Math.max(4, cellWidth - TAB_PAD_LEFT - TAB_PAD_RIGHT);
    cellWidth = inner + TAB_PAD_LEFT + TAB_PAD_RIGHT;
    const total = count * cellWidth + (count - 1) * separator;
    let first = 0;
    let visibleCount = count;
    if (total > tabsArea) {
      visibleCount = Math.max(1, Math.floor((tabsArea + separator) / (cellWidth + separator)));
      first = Math.max(
        0,
        Math.min(this.activeTabIndex - Math.floor(visibleCount / 2), count - visibleCount),
      );
    }
    const parts: string[] = [];
    let col = 0;
    for (let i = first; i < Math.min(count, first + visibleCount); i += 1) {
      const tab = this.tabList[i];
      if (tab === undefined) {
        continue;
      }
      if (col > 0) {
        parts.push("\x1b[2m│\x1b[22m");
        col += 1;
      }
      const tabTitle = stripControlChars(tab.title);
      const tabUrl = stripControlChars(tab.url);
      const raw = `${i + 1}: ${tabTitle.length > 0 ? tabTitle : tabUrl.length > 0 ? tabUrl : "New tab"}`;
      const active = i === this.activeTabIndex;
      if (active) {
        this.marqueeLabel = raw;
        this.marqueeInner = inner;
      }
      const content = active
        ? raw.length <= inner
          ? raw.padEnd(inner)
          : this.marqueeWindow()
        : truncate(raw, inner).padEnd(inner);
      const hovered = i === this.hoveredTabIndex;
      const glyphStyle = this.hoveredClose ? "\x1b[1;4m×\x1b[24;22m" : "\x1b[1m×\x1b[22m";
      const restoreOuter = active ? "" : "\x1b[2m";
      const closeGlyph = hovered ? ` ${glyphStyle}${restoreOuter} ` : " ".repeat(TAB_PAD_RIGHT);
      const padded = `${" ".repeat(TAB_PAD_LEFT)}${content}${closeGlyph}`;
      this.tabCells.push({ start: col, end: col + cellWidth, index: i });
      parts.push(active ? `\x1b[7m${padded}\x1b[27m` : `\x1b[2m${padded}\x1b[22m`);
      col += cellWidth;
    }
    if (col + separator + PLUS_WIDTH <= this.width) {
      parts.push("\x1b[2m│\x1b[22m");
      col += separator;
      this.plusCell = { start: col, end: col + PLUS_WIDTH };
      const plusBody = "  +  ";
      parts.push(this.hoveredPlus ? `\x1b[7m${plusBody}\x1b[27m` : `\x1b[2m${plusBody}\x1b[22m`);
      col += PLUS_WIDTH;
    }
    return ansiTruncate(parts.join(""), this.width);
  }

  private applyScrollbar(rows: ScreenRow[]): void {
    const tab = this.tab;
    const viewport = this.viewportRows();
    const total = tab.doc.length;
    if (total <= viewport) {
      return;
    }
    const maxScroll = Math.max(0, this.maxScroll());
    const thumbSize = Math.max(1, Math.round((viewport * viewport) / total));
    const thumbStart =
      maxScroll === 0
        ? 0
        : Math.min(
            viewport - thumbSize,
            Math.round((tab.scroll / maxScroll) * (viewport - thumbSize)),
          );
    for (let i = 0; i < viewport; i += 1) {
      const row = rows[CONTENT_ROW + i];
      if (row === undefined) {
        break;
      }
      const isThumb = i >= thumbStart && i < thumbStart + thumbSize;
      rows[CONTENT_ROW + i] = {
        ...row,
        bar: isThumb ? "\x1b[1m┃\x1b[22m" : "\x1b[2m│\x1b[22m",
      };
    }
  }

  private statusInfo(): string {
    const tab = this.tab;
    const parts: string[] = [];
    if (tab.search.length > 0 && tab.matches.length > 0) {
      parts.push(`match ${tab.matchIndex + 1}/${tab.matches.length}`);
    }
    const max = this.maxScroll();
    const percent = max === 0 ? 100 : Math.round((tab.scroll / max) * 100);
    parts.push(`${percent}%`);
    parts.push(`tab ${this.activeTabIndex + 1}/${this.tabList.length}`);
    if (tab.source === "mirror") {
      parts.push("mirror");
    } else if (tab.source === "headless") {
      parts.push("headless");
    }
    if (tab.fromCache) {
      parts.push("cache");
    }
    if (tab.links.length > 0) {
      parts.push(tab.links.length === 1 ? "1 link" : `${tab.links.length} links`);
    }
    if (tab.images.length > 0) {
      parts.push(tab.images.length === 1 ? "1 img" : `${tab.images.length} imgs`);
    }
    const maxMeta = Math.max(12, Math.floor(this.width * 0.5));
    let text = parts.join(" · ");
    while (text.length > maxMeta && parts.length > 2) {
      parts.pop();
      text = parts.join(" · ");
    }
    return text;
  }

  private hintCandidates(): readonly string[] {
    switch (this.modeValue) {
      case "address":
        return ["Enter go · Esc cancel · Ctrl/Cmd+V paste", "Enter · Esc"];
      case "search":
        return ["Enter search · Esc cancel · n/N next/prev", "Enter · Esc · n/N"];
      case "bookmarks":
        return ["1-9 open · Esc close", "1-9 · Esc"];
      case "help":
        return ["any key closes", "any key"];
      case "image":
        return ["Esc or click outside closes · drag selects", "Esc closes"];
      default:
        return [
          "o open · / search · Tab links Enter open · b/f back/forward · m bookmark · v bookmarks · t tab · w close · E export · ? help",
          "o open · / search · Tab links · Enter open · b/f · m bookmark · t tab · E export · ? help",
          "o open · / search · Tab links · ? help",
          "o open · / search · ? help",
          "o · / · ? help",
        ];
    }
  }

  private statusLine(): string {
    const meta = ` ${stripControlChars(this.statusInfo())} `;
    const budget = Math.max(1, this.width - meta.length - 1);
    const hints = this.hintCandidates();
    const shortest = hints[hints.length - 1] ?? "";
    const msg = this.modeValue === "search" ? "" : stripControlChars(this.message);
    const msgMin = msg.length > 0 ? Math.min(msg.length, 20) + 3 : 0;
    let chosenHint = shortest;
    for (const candidate of hints) {
      if (candidate.length + msgMin <= budget) {
        chosenHint = candidate;
        break;
      }
    }
    let left: string;
    if (this.modeValue === "search") {
      const prompt = `/${stripControlChars(this.inputValue)}█`;
      const hintBudget = Math.max(1, budget - prompt.length - 3);
      const hint = chosenHint.length <= hintBudget ? chosenHint : shortest;
      left = ` ${prompt} · \x1b[2m${hint}\x1b[22m`;
    } else {
      let msgPart = "";
      if (msg.length > 0) {
        const room = budget - chosenHint.length - 3;
        if (room >= 6) {
          msgPart = `${truncate(msg, room)} · `;
        }
      }
      left = ` ${msgPart}\x1b[2m${chosenHint}\x1b[22m`;
    }
    const leftPlain = stripAnsiText(left);
    const gap = Math.max(1, this.width - leftPlain.length - meta.length);
    return ansiTruncate(`${left}${" ".repeat(gap)}\x1b[2m${meta}\x1b[22m`, this.width);
  }

  private addressRow(tab: Tab): string {
    const safeUrl = stripControlChars(tab.url);
    const safeTitle = stripControlChars(tab.title);
    const canBack = tab.historyIndex > 0;
    const canForward = tab.historyIndex >= 0 && tab.historyIndex < tab.history.length - 1;
    const back = canBack ? " ←  " : "\x1b[2m ←  \x1b[22m";
    const forward = canForward ? " →  " : "\x1b[2m →  \x1b[22m";
    const reload = tab.url.length > 0 ? " ↻  " : "\x1b[2m ↻  \x1b[22m";
    const prefix = `${back}${forward}${reload}`;
    const counter = `[${this.activeTabIndex + 1}/${this.tabList.length}]`;
    let rest: string;
    if (this.modeValue === "address") {
      const safeInput = stripControlChars(this.inputValue);
      const shown = this.addressSelectAll ? `\x1b[7m${safeInput}\x1b[27m` : safeInput;
      rest = `> ${shown}█  ${counter}`;
    } else if (this.loadingValue) {
      const glyph = SPINNER[this.spinnerIndex % SPINNER.length] ?? "⠋";
      rest = `\x1b[1m${glyph} Loading\x1b[22m \x1b[2m${stripControlChars(this.loadingUrl)}\x1b[22m  ${counter}`;
    } else {
      const label = safeUrl.length > 0 ? safeUrl : "about:blank";
      const url = this.modeValue === "normal" ? `\x1b[1m${label}\x1b[22m` : label;
      const title = safeTitle.length > 0 ? `\x1b[2m — ${safeTitle}\x1b[22m` : "";
      rest = `${url}${title}  ${counter}`;
    }
    return ansiTruncate(prefix + rest, this.width);
  }

  private viewportContent(tab: Tab, firstRow: number): ScreenRow[] {
    const viewport = this.viewportRows();
    const indent = " ".repeat(MARGIN);
    if (this.modeValue === "bookmarks") {
      const lines = [
        "Bookmarks (esc to close)",
        "",
        ...this.bookmarks.map(
          (bookmark, index) =>
            `${index + 1}. ${stripControlChars(bookmark.title)} — ${stripControlChars(bookmark.url)}`,
        ),
      ];
      return lines
        .slice(0, viewport)
        .map((text) => ({ text: lineIndent(indent, text), image: null }));
    }
    if (this.modeValue === "help") {
      return HELP_LINES.slice(0, viewport).map((text) => ({
        text: lineIndent(indent, text),
        image: null,
      }));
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
      if (line.sideImage !== undefined) {
        const sideImage = line.sideImage;
        for (let r = 0; r < sideImage.rows; r += 1) {
          const screenRow = firstRow + i + r;
          if (screenRow <= this.height - 2) {
            this.imageHits.set(screenRow, {
              image: sideImage.image,
              colStart: MARGIN,
              colEnd: MARGIN + sideImage.cols,
            });
          }
        }
      } else if (line.image !== null) {
        this.imageHits.set(firstRow + i, {
          image: line.image,
          colStart: 0,
          colEnd: this.width,
        });
      }
      if (line.style === "rule") {
        rows.push({
          text: `${indent}\x1b[2m${"─".repeat(this.contentWidth())}\x1b[22m`,
          image: null,
        });
        continue;
      }
      const search =
        tab.search.length > 0 ? { query: tab.search, active: docIndex === activeLine } : undefined;
      const selectionRange = this.selectionRangeFor(docIndex);
      const styled = renderLineWithHits(line.text, {
        style: line.style,
        links: tab.links,
        ...(search === undefined ? {} : { search }),
        ...(selectionRange === undefined ? {} : { selection: selectionRange }),
        ...(tab.focusedLink === null ? {} : { focusedLink: tab.focusedLink }),
      });
      if (styled.hits.length > 0) {
        this.linkHits.set(
          firstRow + i,
          styled.hits.map((hit) => ({
            ...hit,
            start: hit.start + MARGIN,
            end: hit.end + MARGIN,
          })),
        );
      }
      const screenRow = firstRow + i;
      const spanRows = line.sideImage?.rows ?? IMAGE_ROWS;
      const fitsAboveStatus =
        line.image !== null && screenRow + spanRows <= Math.max(4, this.height) - 2;
      const image =
        line.image === null || !fitsAboveStatus
          ? null
          : (this.imageEscapes.get(line.image.url) ?? null);
      rows.push({
        text: lineIndent(indent, styled.text),
        image,
        ...(image !== null ? { col: MARGIN + 1 } : {}),
      });
    }
    return rows;
  }

  private renderImageModal(): ScreenRow[] {
    const height = Math.max(4, this.height);
    const rows: ScreenRow[] = Array.from({ length: height }, () => ({
      text: "",
      image: null,
    }));
    const modal = this.modal;
    if (modal === null) {
      return rows;
    }
    const modalAlt = stripControlChars(modal.alt);
    const title = ` ${modalAlt.length > 0 ? modalAlt : "image"} — Esc o click fuori per chiudere`;
    rows[0] = { text: truncate(title, this.width), image: null };
    rows[height - 1] = {
      text: truncate(` ${stripControlChars(modal.url)}`, this.width),
      image: null,
    };
    if (modal.escape !== null && modal.fit !== null) {
      const rect = this.modalRect();
      if (rect !== null) {
        const rowIndex = Math.max(1, Math.min(height - 2, rect.row));
        rows[rowIndex] = { text: "", image: modal.escape, col: rect.col + 1 };
      }
    } else {
      const middle = Math.floor(height / 2);
      const failure =
        this.protocolValue === "none"
          ? " Inline images are not supported by this terminal — Esc closes"
          : " Image could not be loaded — Esc closes";
      rows[middle] = {
        text: modal.failed ? failure : " Loading image…",
        image: null,
      };
    }
    this.lastPlainRows = rows.map((row) => stripAnsiText(row.text));
    return this.applyScreenSelection(rows);
  }

  /** Rows of the current screen: address bar, separator, viewport, status bar. */
  render(): ScreenRow[] {
    const tab = this.tab;
    const height = Math.max(4, this.height);
    this.linkHits.clear();
    this.imageHits.clear();
    if (this.modeValue === "image") {
      return this.renderImageModal();
    }
    const rows: ScreenRow[] = [
      { text: this.addressRow(tab), image: null },
      { text: "", image: null },
      { text: this.renderTabBar(), image: null },
      { text: `\x1b[2m${"─".repeat(this.width)}\x1b[22m`, image: null },
    ];
    rows.push(...this.viewportContent(tab, CONTENT_ROW));
    while (rows.length < height - 2) {
      rows.push({ text: "", image: null });
    }
    this.applyScrollbar(rows);
    rows.push({ text: `\x1b[2m${"─".repeat(this.width)}\x1b[22m`, image: null });
    rows.push({ text: this.statusLine(), image: null });
    const finalRows = rows.slice(0, height);
    this.lastPlainRows = finalRows.map((row) => stripAnsiText(row.text));
    return this.applyScreenSelection(finalRows);
  }

  private applyScreenSelection(rows: readonly ScreenRow[]): ScreenRow[] {
    if (this.selection === null || this.selection.kind !== "screen") {
      return [...rows];
    }
    const { anchor, focus } = this.selection;
    const swap = anchor.row > focus.row || (anchor.row === focus.row && anchor.col > focus.col);
    const start = swap ? focus : anchor;
    const end = swap ? anchor : focus;
    return rows.map((row, index) => {
      if (index < start.row || index > end.row) {
        return row;
      }
      const from = index === start.row ? start.col : 0;
      const to = index === end.row ? end.col + 1 : Number.MAX_SAFE_INTEGER;
      return { ...row, text: applyInverseRange(row.text, from, to) };
    });
  }
}
