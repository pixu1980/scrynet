import { homedir } from "node:os";
import type { ScrynetConfig } from "../config/config.js";
import { resolveStateDir } from "../config/paths.js";
import type { PageImage, PageLink } from "../extract/readability.js";
import { clearCache } from "../fetch/cache.js";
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
  allocateImageId,
  cropImageRect,
  encodeKitty,
  fitImageToCells,
  type ImageProtocol,
  imageEscape,
  kittyImageData,
  kittyPlacement,
  measureImage,
  placeholderFor,
  wrapTmuxPassthrough,
} from "../render/images.js";
import { articleToMarkdown } from "../render/markdown.js";
import { type LinkHit, renderLineWithHits, visibleText } from "../render/style.js";
import { stripControlChars } from "../sanitize.js";
import {
  appendHistory,
  type Bookmark,
  CACHE_TTL_CHOICES,
  type CacheTtlPreset,
  clearBookmarks,
  clearHistory,
  clearSession,
  clearSettings,
  defaultSettings,
  effectiveConfig,
  type HistoryEntry,
  IMAGE_CHOICES,
  type ImageSetting,
  LINE_WIDTH_CHOICES,
  type LineWidthSetting,
  loadBookmarks,
  loadHistory,
  loadSettings,
  normalizeSettings,
  RATE_LIMIT_CHOICES,
  type RateLimitPreset,
  SEARCH_ENGINE_CHOICES,
  type SearchEngineSetting,
  type SessionState,
  type SessionTab,
  type SettingsState,
  saveBookmarks,
  saveHistory,
  saveSession,
  saveSettings,
  TIMEOUT_CHOICES,
  type TimeoutPreset,
  toggleBookmark,
} from "../state/state.js";
import { paintRole, resolveTheme, THEME_NAMES, type Theme, type ThemeName } from "../theme.js";
import { defaultWriteExport } from "./export.js";
import type { Key, MouseKey } from "./keys.js";
import { parseKeys } from "./keys.js";
import {
  cycleChoice,
  renderSettingsRows,
  type SettingId,
  type SettingRow,
  settingsRows,
  themeChoices,
} from "./settings.js";
import { TabBar } from "./tabbar.js";
import {
  ansiTruncate,
  applyInverseRange,
  lineIndent,
  stripAnsiText,
  trailingIncompleteEscape,
  truncate,
} from "./text.js";

export type AppMode = "normal" | "address" | "search" | "bookmarks" | "help" | "image" | "settings";

import type { ScreenRow } from "./screen.js";

export type { ScreenRow } from "./screen.js";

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

interface SideImageRegion {
  readonly anchor: number;
  readonly image: PageImage;
  readonly cols: number;
  readonly rows: number;
  readonly focused: boolean;
}

interface ModalRect {
  readonly row: number;
  readonly col: number;
  readonly rows: number;
  readonly cols: number;
}

type ToolbarControl = "back" | "forward" | "reload" | "site" | "settings";

interface TopBarLayout {
  readonly middleWidth: number;
  readonly site: {
    readonly text: string;
    readonly start: number;
    readonly end: number;
  } | null;
  readonly counter: {
    readonly text: string;
    readonly start: number;
    readonly end: number;
  } | null;
  readonly settings: {
    readonly text: string;
    readonly start: number;
    readonly end: number;
  };
  readonly backEnabled: boolean;
  readonly forwardEnabled: boolean;
  readonly reloadEnabled: boolean;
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
  readonly loading: boolean;
  readonly loadingUrl: string;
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
  loading: boolean;
  loadingUrl: string;
  spinnerIndex: number;
  navigationVersion: number;
  pending: Promise<void>;
  notice: string;
  closed: boolean;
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
const NAV_BUTTON_WIDTH = 4;
const NAV_BACK_START = 0;
const NAV_FORWARD_START = NAV_BACK_START + NAV_BUTTON_WIDTH;
const NAV_RELOAD_START = NAV_FORWARD_START + NAV_BUTTON_WIDTH;
const NAV_URL_START = NAV_RELOAD_START + NAV_BUTTON_WIDTH;
const HOME_ICON = "⌂";
const SETTINGS_ICON = "⚙";
const WHEEL_STEP = 1;
const TAB_ROW = 2;
const CONTENT_ROW = 4;
const SPINNER = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];

const HELP_LINES = [
  "scrynet help — press any key to close",
  "[>o<] S C R Y N E T — Browse beyond the pixels.",
  "Judgment day for bloated browsers.",
  "tab spinner  loading is shown on the tab strip, not the address bar",
  "",
  "o            open URL",
  "/            search in page (Enter confirm, n/N next/prev)",
  "j/k d/u g/G  scroll line / page / top / bottom",
  "b/f          back / forward",
  "m            toggle bookmark",
  "v            bookmarks list",
  "s            settings: appearance, content, network, data (top-right ⚙)",
  "↑↓ PgUp/PgDn  settings rows · ←→ change · Enter/Space activate · Esc close",
  "⌂            site root (click home icon or site name)",
  "E            export markdown to file",
  "Tab/S-Tab    focus next / previous link",
  "Enter        open focused link (or 1-9 numbered link)",
  "t w ] [      new tab / close tab / next tab / prev tab",
  "q            quit",
];

function siteNameForUrl(rawUrl: string): string {
  if (rawUrl.trim().length === 0 || rawUrl.startsWith("about:")) {
    return "";
  }
  try {
    const url = new URL(rawUrl);
    if (url.protocol !== "http:" && url.protocol !== "https:") {
      return "";
    }
    return url.hostname.replace(/^www\./i, "");
  } catch {
    return "";
  }
}

function siteRootForUrl(rawUrl: string): string | null {
  try {
    const url = new URL(rawUrl);
    if (url.protocol !== "http:" && url.protocol !== "https:") {
      return null;
    }
    return `${url.origin}/`;
  } catch {
    return null;
  }
}

function referencedImageUrls(markdown: string): string[] {
  const urls: string[] = [];
  const seen = new Set<string>();
  let inCode = false;
  for (const line of markdown.split("\n")) {
    if (line.trimStart().startsWith("```")) {
      inCode = !inCode;
      continue;
    }
    if (inCode) {
      continue;
    }
    const pattern = /!\[[^\]]*\]\(([^)]+)\)/g;
    let match = pattern.exec(line);
    while (match !== null) {
      const raw = (match[1] ?? "").trim();
      match = pattern.exec(line);
      if (raw.length === 0 || seen.has(raw)) {
        continue;
      }
      seen.add(raw);
      urls.push(raw);
    }
  }
  return urls;
}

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
    loading: false,
    loadingUrl: "",
    spinnerIndex: 0,
    navigationVersion: 0,
    pending: Promise.resolve(),
    notice: "",
    closed: false,
  };
}

export class App {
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
  private bookmarks: Bookmark[];
  private historyEntries: HistoryEntry[];
  private readonly imageEscapes = new Map<string, string | null>();
  private readonly imageTried = new Set<string>();
  private readonly imageFetches = new Map<string, Promise<void>>();
  private readonly imageBytes = new Map<string, Uint8Array>();
  private readonly imageSizes = new Map<
    string,
    { readonly width: number; readonly height: number }
  >();
  private readonly kittyIds = new Map<string, number>();
  private readonly kittyUploaded = new Set<number>();
  private readonly kittyUploadQueued = new Set<string>();
  private readonly kittyPayloads = new Map<string, string | null>();
  private readonly pendingImageUploads: string[] = [];
  private readonly linkHits = new Map<number, readonly LinkHit[]>();
  private readonly imageHits = new Map<number, ImageHit>();
  private readonly tabBar = new TabBar();
  private hoveredTabIndex: number | null = null;
  private hoveredClose = false;
  private hoveredPlus = false;
  private hoveredControl: ToolbarControl | null = null;
  private readonly baseConfig: ScrynetConfig;
  private config: ScrynetConfig;
  private settingsValue: SettingsState;
  private settingsSelected = 0;
  private settingsScroll = 0;
  private settingsEditing = false;
  private settingsEditValue = "";
  private readonly settingsRowActions = new Map<number, SettingId>();
  private readonly imageBoxes = new Map<string, ImageBox>();
  private modal: ModalState | null = null;
  private addressSelectAll = false;
  private lastUrlClick: { readonly time: number; readonly column: number } | null = null;

  constructor(options: AppOptions) {
    this.baseConfig = options.config;
    this.env = options.env ?? process.env;
    this.home = options.home ?? homedir();
    this.settingsValue = loadSettings(this.env, this.home, this.baseConfig);
    this.config = effectiveConfig(this.baseConfig, this.settingsValue);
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

  /** Active theme name (mono when NO_COLOR / TERM=dumb forces it). */
  get theme(): ThemeName {
    return this.activeTheme.name;
  }

  get themePreference(): ThemeName {
    return this.settingsValue.theme;
  }

  get settings(): SettingsState {
    return this.settingsValue;
  }

  get reducedMotion(): boolean {
    return this.settingsValue.reducedMotion;
  }

  get activeConfig(): ScrynetConfig {
    return this.config;
  }

  private get activeTheme(): Theme {
    return resolveTheme(this.settingsValue.theme, this.env);
  }

  get loading(): boolean {
    return this.tabList.some((tab) => tab.loading);
  }

  /** Advance every loading tab's spinner; the terminal calls this while fetching. */
  tickSpinner(): void {
    if (this.settingsValue.reducedMotion) {
      return;
    }
    for (const tab of this.tabList) {
      if (tab.loading) {
        tab.spinnerIndex = (tab.spinnerIndex + 1) % SPINNER.length;
      }
    }
  }

  get protocol(): ImageProtocol {
    return this.protocolValue;
  }

  /** Reflow every loaded tab to the new terminal size. */
  resize(width: number, height: number): void {
    this.width = Math.max(20, width);
    this.height = Math.max(4, height);
    for (const [url, size] of this.imageSizes) {
      const fit = fitImageToCells(size.width, size.height, this.sideImageMaxCols(), IMAGE_ROWS);
      this.imageBoxes.set(url, fit);
      if (this.protocolValue !== "kitty") {
        const bytes = this.imageBytes.get(url);
        const sequence =
          bytes === undefined ? null : imageEscape(this.protocolValue, bytes, fit.cols, fit.rows);
        const tmux = (this.env.TMUX ?? "").length > 0;
        this.imageEscapes.set(
          url,
          tmux && sequence !== null ? wrapTmuxPassthrough(sequence) : sequence,
        );
      }
    }
    for (const tab of this.tabList) {
      if (tab.markdown.length > 0) {
        tab.doc = this.buildTabDocument(tab.markdown, tab.images);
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
    return this.protocolValue === "none" || this.settingsValue.images === "off" ? 0 : IMAGE_ROWS;
  }

  private buildTabDocument(markdown: string, images: readonly PageImage[]): DocLine[] {
    const imagesOff = this.settingsValue.images === "off";
    return buildDocument(markdown, this.contentWidth(), imagesOff ? [] : images, {
      imageRows: this.imageRows(),
      ...(imagesOff ? { imageBoxes: new Map() } : { imageBoxes: this.imageBoxes }),
    });
  }

  private reflowTabs(): void {
    for (const tab of this.tabList) {
      if (tab.markdown.length > 0) {
        tab.doc = this.buildTabDocument(tab.markdown, tab.images);
      }
    }
    this.clampScroll();
  }

  private sideImageMaxCols(): number {
    return Math.max(8, Math.min(28, Math.floor(this.contentWidth() / 3)));
  }

  /** Reading width: cap long lines so text stays comfortable to read. */
  private contentWidth(): number {
    const available = this.width - MARGIN * 2 - 1;
    const measure =
      this.settingsValue.lineWidth === "full" ? available : this.settingsValue.lineWidth;
    return Math.max(20, Math.min(available, measure));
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

  private enqueueTab(tab: Tab, task: () => Promise<void> | void): void {
    let result: Promise<void> | void;
    try {
      result = task();
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      tab.notice = `Error: ${reason}`;
      if (tab === this.tab) {
        this.message = tab.notice;
      }
      return;
    }
    const run = Promise.resolve(result).catch((error: unknown) => {
      if (tab.closed) {
        return;
      }
      const reason = error instanceof Error ? error.message : String(error);
      tab.notice = `Error: ${reason}`;
      if (tab === this.tab) {
        this.message = tab.notice;
      }
    });
    tab.pending = run;
  }

  /** Wait for the active tab's latest navigation task (tests and terminal loop). */
  async settle(): Promise<void> {
    await this.tab.pending;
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
      await this.navigate(active, active.url, { push: false, historyIndex: active.historyIndex });
      const maxScroll = Math.max(0, this.tab.doc.length - this.viewportRows());
      this.tab.scroll = Math.max(0, Math.min(savedScroll, maxScroll));
    }
    this.persistSession();
  }

  private lazyLoadTab(tab: Tab): void {
    if (tab.markdown.length > 0 || tab.url.length === 0 || tab.loading || tab.closed) {
      return;
    }
    const url = tab.url;
    const historyIndex = tab.historyIndex;
    const savedScroll = tab.scroll;
    this.enqueueTab(tab, async () => {
      if (tab.closed || tab.markdown.length > 0) {
        return;
      }
      await this.navigate(tab, url, { push: false, historyIndex });
      if (tab.closed) {
        return;
      }
      if (this.tab === tab) {
        const maxScroll = Math.max(0, tab.doc.length - this.viewportRows());
        tab.scroll = Math.max(0, Math.min(savedScroll, maxScroll));
      }
    });
  }

  private async navigate(
    tab: Tab,
    rawUrl: string,
    options: { push: boolean; historyIndex?: number },
  ): Promise<void> {
    if (tab.closed) {
      return;
    }
    let normalized: string;
    try {
      normalized = sanitizeUrl(rawUrl, this.config.trackingParams);
    } catch (error) {
      if (tab.closed) {
        return;
      }
      const reason = error instanceof Error ? error.message : String(error);
      tab.notice = `Error: ${reason}`;
      if (tab === this.tab) {
        this.message = tab.notice;
      }
      return;
    }
    tab.navigationVersion += 1;
    const requestVersion = tab.navigationVersion;
    tab.loading = true;
    tab.loadingUrl = normalized;
    tab.spinnerIndex = 0;
    let loaded: LoadedPage;
    try {
      loaded = await this.loadPageImpl(normalized, this.config);
    } catch (error) {
      if (tab.closed || tab.navigationVersion !== requestVersion) {
        return;
      }
      tab.loading = false;
      tab.loadingUrl = "";
      const reason = error instanceof Error ? error.message : String(error);
      tab.notice = `Error: ${reason}`;
      if (tab === this.tab) {
        this.message = tab.notice;
      }
      return;
    }
    if (tab.closed || tab.navigationVersion !== requestVersion) {
      return;
    }
    const markdown = articleToMarkdown(loaded.article);
    if (this.protocolValue !== "none" && this.settingsValue.images !== "off") {
      await this.prefetchPageImages(tab, requestVersion, markdown);
      if (tab.closed || tab.navigationVersion !== requestVersion) {
        return;
      }
    }
    tab.loading = false;
    tab.loadingUrl = "";
    tab.spinnerIndex = 0;
    const doc = this.buildTabDocument(markdown, loaded.article.images);
    if (options.push && tab.historyIndex >= 0) {
      const previous = tab.historySnapshots[tab.historyIndex];
      if (previous !== undefined) {
        tab.historySnapshots[tab.historyIndex] = { ...previous, scroll: tab.scroll };
      }
    }
    if (this.tab === tab) {
      this.selection = null;
    }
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

    const notice =
      loaded.warning ??
      (loaded.source === "mirror"
        ? "Loaded via reader mirror"
        : loaded.usedHeadless
          ? "Rendered with headless fallback."
          : "");
    tab.notice = notice;
    if (this.tab === tab) {
      this.message = notice;
    }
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
    const tab = this.tab;
    const run = this.navigate(tab, rawUrl, { push: true });
    tab.pending = run;
    await run;
  }

  private restoreSnapshot(tab: Tab, index: number, snapshot: TabSnapshot): void {
    tab.navigationVersion += 1;
    tab.loading = false;
    tab.loadingUrl = "";
    tab.spinnerIndex = 0;
    tab.url = snapshot.url;
    tab.title = snapshot.title;
    tab.markdown = snapshot.markdown;
    tab.links = [...snapshot.links];
    tab.images = [...snapshot.images];
    tab.source = snapshot.source;
    tab.fromCache = snapshot.fromCache;
    tab.doc = this.buildTabDocument(snapshot.markdown, snapshot.images);
    tab.search = "";
    tab.matches = [];
    tab.matchIndex = 0;
    tab.focusedLink = null;
    tab.historyIndex = index;
    const maxScroll = Math.max(0, tab.doc.length - this.viewportRows());
    tab.scroll = Math.max(0, Math.min(snapshot.scroll, maxScroll));
    tab.notice = "";
    if (this.tab === tab) {
      this.selection = null;
      this.message = "";
    }
  }

  private async goHistory(tab: Tab, delta: number): Promise<void> {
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
    await this.navigate(tab, url, { push: false, historyIndex: target });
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
    const lineIndex = tab.doc.findIndex(
      (line) => line.text.includes(marker) || line.linkIndex === link.index,
    );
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
    this.hoveredControl = null;
    this.tabBar.reset();
    this.tabList.push(blankTab());
    this.activeTabIndex = this.tabList.length - 1;
    this.inputValue = "";
    this.message = "";
    const startPage = this.settingsValue.startPage;
    if (startPage !== "blank") {
      this.modeValue = "normal";
      const tab = this.tab;
      this.enqueueTab(tab, () => this.navigate(tab, startPage, { push: true }));
    } else {
      this.modeValue = "address";
    }
    this.persistSession();
  }

  private activateTab(index: number): void {
    this.hoveredControl = null;
    const count = this.tabList.length;
    if (count === 0) {
      return;
    }
    this.activeTabIndex = Math.max(0, Math.min(index, count - 1));
    this.modeValue = "normal";
    const tab = this.tab;
    this.message = tab.notice;
    this.tabBar.reset();
    this.persistSession();
    this.lazyLoadTab(tab);
  }

  private closeTabIndex(index: number): void {
    if (index < 0 || index >= this.tabList.length) {
      return;
    }
    this.selection = null;
    const closing = this.tabList[index];
    if (closing !== undefined) {
      closing.closed = true;
      closing.loading = false;
      closing.loadingUrl = "";
    }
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
    this.hoveredControl = null;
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
    this.tabBar.reset();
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
    const tab = this.tab;
    const link = tab.links.find((candidate) => candidate.index === index);
    if (link === undefined) {
      this.message = `No link ${index} on this page`;
      return;
    }
    this.enqueueTab(tab, () => this.navigate(tab, link.url, { push: true }));
  }

  private looksLikeUrl(value: string): boolean {
    const trimmed = value.trim();
    if (trimmed.length === 0 || /\s/.test(trimmed)) {
      return false;
    }
    if (/^https?:\/\//i.test(trimmed)) {
      return true;
    }
    if (/^[a-z][a-z0-9+.-]*:/i.test(trimmed)) {
      return true;
    }
    if (/^(localhost|127\.0\.0\.1|\[[0-9a-f:]+\])(?::\d+)?(?:[/?#].*)?$/i.test(trimmed)) {
      return true;
    }
    return /^[^/?#:]+(?:\.[^/?#:]+)+(?::\d+)?(?:[/?#].*)?$/i.test(trimmed);
  }

  private addressTarget(raw: string): string | null {
    const trimmed = raw.trim();
    if (trimmed.length === 0) {
      return null;
    }
    if (this.looksLikeUrl(trimmed)) {
      return trimmed;
    }
    if (this.settingsValue.searchEngine === "duckduckgo") {
      return `https://duckduckgo.com/?q=${encodeURIComponent(trimmed)}`;
    }
    if (this.settingsValue.searchEngine === "google") {
      return `https://www.google.com/search?q=${encodeURIComponent(trimmed)}`;
    }
    return null;
  }

  private handleAddressKey(key: Key): void {
    if (key.name === "esc") {
      this.modeValue = "normal";
      this.inputValue = "";
      this.addressSelectAll = false;
      return;
    }
    if (key.name === "enter") {
      const tab = this.tab;
      const value = this.inputValue;
      this.inputValue = "";
      this.addressSelectAll = false;
      this.modeValue = "normal";
      const target = this.addressTarget(value);
      if (target !== null) {
        this.enqueueTab(tab, () => this.navigate(tab, target, { push: true }));
      } else if (value.trim().length > 0) {
        this.message = "Not a URL (search engine disabled)";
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
      const tab = this.tab;
      const bookmark = this.bookmarks[Number(key.char) - 1];
      this.modeValue = "normal";
      if (bookmark !== undefined) {
        this.enqueueTab(tab, () => this.navigate(tab, bookmark.url, { push: true }));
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
      if (char === "s") {
        this.openSettings();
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
        const tab = this.tab;
        this.enqueueTab(tab, () => this.goHistory(tab, -1));
        return;
      }
      if (char === "f") {
        const tab = this.tab;
        this.enqueueTab(tab, () => this.goHistory(tab, 1));
        return;
      }
      if (char === "r") {
        const tab = this.tab;
        const url = tab.url;
        if (url.length > 0) {
          this.enqueueTab(tab, () => this.navigate(tab, url, { push: false }));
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
      const tab = this.tab;
      this.enqueueTab(tab, () => this.goHistory(tab, -1));
    } else if (name === "right") {
      const tab = this.tab;
      this.enqueueTab(tab, () => this.goHistory(tab, 1));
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
      const tab = this.tab;
      const url = tab.url;
      if (url.length > 0) {
        this.enqueueTab(tab, () => this.navigate(tab, url, { push: false }));
      }
      return;
    }
    if (this.modeValue === "settings") {
      this.handleSettingsKey(key);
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
      const cell = this.tabBar.cells.find(
        (candidate) => column >= candidate.start && column < candidate.end,
      );
      if (cell !== undefined) {
        hovered = cell.index;
        onClose = column >= cell.end - 3;
      } else if (
        this.tabBar.plusCell !== null &&
        column >= this.tabBar.plusCell.start &&
        column < this.tabBar.plusCell.end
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
    const control = this.toolbarControlAt(this.topBarLayout(this.tab), row, column);
    this.hoveredControl = control;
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
    if (mode === "settings") {
      if (this.modeValue === "settings") {
        this.handleSettingsClick(row, column);
      }
      return;
    }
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
      const cell = this.tabBar.cells.find(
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
      if (
        this.tabBar.plusCell !== null &&
        column >= this.tabBar.plusCell.start &&
        column < this.tabBar.plusCell.end
      ) {
        this.newTab();
      }
      return;
    }
    if (row === 0) {
      const tab = this.tab;
      const layout = this.topBarLayout(tab);
      if (column >= NAV_BACK_START && column < NAV_BACK_START + NAV_BUTTON_WIDTH) {
        if (layout.backEnabled) {
          this.enqueueTab(tab, () => this.goHistory(tab, -1));
        }
        return;
      }
      if (column >= NAV_FORWARD_START && column < NAV_FORWARD_START + NAV_BUTTON_WIDTH) {
        if (layout.forwardEnabled) {
          this.enqueueTab(tab, () => this.goHistory(tab, 1));
        }
        return;
      }
      if (column >= NAV_RELOAD_START && column < NAV_RELOAD_START + NAV_BUTTON_WIDTH) {
        const url = tab.url;
        if (layout.reloadEnabled && url.length > 0) {
          this.enqueueTab(tab, () => this.navigate(tab, url, { push: false }));
        }
        return;
      }
      if (layout.site !== null && column >= layout.site.start && column < layout.site.end) {
        this.navigateSiteRoot();
        return;
      }
      if (column >= layout.settings.start && column < layout.settings.end) {
        this.openSettings();
        return;
      }
      if (column >= NAV_URL_START && column < NAV_URL_START + layout.middleWidth) {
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
    const tab = this.tab;
    this.enqueueTab(tab, () => this.navigate(tab, hit.url, { push: true }));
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
    const tmux = (this.env.TMUX ?? "").length > 0;
    if (this.protocolValue === "kitty") {
      const payload = this.kittyPayloads.get(this.modal.url);
      let sequence: string | null = null;
      if (fit !== null && typeof payload === "string") {
        sequence = kittyPlacement({
          imageId: this.kittyImageId(this.modal.url),
          columns: fit.cols,
          rows: fit.rows,
        });
      }
      const modalEscape = tmux && sequence !== null ? wrapTmuxPassthrough(sequence) : sequence;
      this.modal = {
        ...this.modal,
        fit,
        escape: modalEscape,
        failed: fit === null || sequence === null,
      };
      return;
    }
    const sequence =
      fit === null ? null : imageEscape(this.protocolValue, bytes, fit.cols, fit.rows);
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
    const imagesOff = this.settingsValue.images === "off";
    const unsupported = this.protocolValue === "none" || imagesOff;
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
    } else if (!unsupported && this.imageTried.has(image.url)) {
      this.modal = { ...this.modal, failed: true };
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

  private kittyImageId(url: string): number {
    let id = this.kittyIds.get(url);
    if (id === undefined) {
      id = allocateImageId();
      this.kittyIds.set(url, id);
    }
    return id;
  }

  private kittyInlineEscape(
    url: string,
    columns: number,
    rows: number,
    crop: { readonly sourceY: number; readonly sourceHeight: number } | null,
  ): string | null {
    const payload = this.kittyPayloads.get(url);
    if (typeof payload !== "string") {
      return null;
    }
    const imageId = this.kittyImageId(url);
    const cropOption = crop === null ? {} : { crop };
    const sequence = kittyPlacement({ imageId, columns, rows, ...cropOption });
    return (this.env.TMUX ?? "").length > 0 ? wrapTmuxPassthrough(sequence) : sequence;
  }

  private inlineImageEscape(
    url: string,
    columns: number,
    fullRows: number,
    hiddenRows: number,
    visibleRows: number,
  ): string | null {
    if (this.protocolValue !== "kitty") {
      return this.imageEscapes.get(url) ?? null;
    }
    const size = this.imageSizes.get(url);
    if (size === undefined) {
      return null;
    }
    const crop = cropImageRect(size.width, size.height, fullRows, hiddenRows, visibleRows);
    const renderedRows = crop?.rows ?? visibleRows;
    return this.kittyInlineEscape(
      url,
      columns,
      renderedRows,
      crop === null ? null : { sourceY: crop.sourceY, sourceHeight: crop.sourceHeight },
    );
  }

  private sideImageRegion(tab: Tab, docIndex: number): SideImageRegion | null {
    if (docIndex >= tab.doc.length) {
      return null;
    }
    const start = Math.max(0, docIndex - IMAGE_ROWS + 1);
    for (let index = docIndex; index >= start; index -= 1) {
      const line = tab.doc[index];
      if (line === undefined) {
        break;
      }
      if (line.style === "rule" || line.style === "code") {
        return null;
      }
      const side = line.sideImage;
      if (side === undefined) {
        continue;
      }
      if (docIndex < index + side.rows) {
        return {
          anchor: index,
          image: line.image ?? side.image,
          cols: side.cols,
          rows: side.rows,
          focused: line.linkIndex !== undefined && tab.focusedLink === line.linkIndex,
        };
      }
      return null;
    }
    return null;
  }

  /** Download and encode visible images when the terminal supports a protocol. */
  private async fetchImageAsset(url: string): Promise<void> {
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
        this.imageEscapes.set(url, null);
        return;
      }
      this.imageSizes.set(url, size);
      const fit = fitImageToCells(size.width, size.height, this.sideImageMaxCols(), IMAGE_ROWS);
      if (this.protocolValue === "kitty") {
        const payload = kittyImageData(bytes);
        if (payload === null) {
          this.imageBoxes.set(url, { cols: 0, rows: 0 });
          this.imageEscapes.set(url, null);
          return;
        }
        this.kittyPayloads.set(url, payload);
        this.kittyImageId(url);
        this.imageBoxes.set(url, fit);
      } else {
        this.imageBoxes.set(url, fit);
        const sequence = imageEscape(this.protocolValue, bytes, fit.cols, fit.rows);
        const tmux = (this.env.TMUX ?? "").length > 0;
        this.imageEscapes.set(
          url,
          tmux && sequence !== null ? wrapTmuxPassthrough(sequence) : sequence,
        );
      }
    } catch {
      this.imageBoxes.set(url, { cols: 0, rows: 0 });
      this.imageEscapes.set(url, null);
    } finally {
      this.imageTried.add(url);
    }
  }

  private loadImageAsset(url: string): Promise<void> {
    if (this.imageTried.has(url)) {
      return Promise.resolve();
    }
    const existing = this.imageFetches.get(url);
    if (existing !== undefined) {
      return existing;
    }
    const task = this.fetchImageAsset(url);
    this.imageFetches.set(url, task);
    void task.finally(() => {
      if (this.imageFetches.get(url) === task) {
        this.imageFetches.delete(url);
      }
    });
    return task;
  }

  private ensureKittyUpload(url: string): void {
    if (this.protocolValue !== "kitty" || this.kittyUploadQueued.has(url)) {
      return;
    }
    const payload = this.kittyPayloads.get(url);
    if (typeof payload !== "string") {
      return;
    }
    const imageId = this.kittyImageId(url);
    const sequence = encodeKitty(payload, { imageId, transmitOnly: true });
    const wrapped = (this.env.TMUX ?? "").length > 0 ? wrapTmuxPassthrough(sequence) : sequence;
    this.pendingImageUploads.push(wrapped);
    this.kittyUploadQueued.add(url);
    this.kittyUploaded.add(imageId);
  }

  /** Drain queued transmit-only image uploads (called by the terminal before painting). */
  drainImageUploads(): string {
    if (this.pendingImageUploads.length === 0) {
      return "";
    }
    return this.pendingImageUploads.splice(0).join("");
  }

  private async prefetchPageImages(
    tab: Tab,
    requestVersion: number,
    markdown: string,
  ): Promise<void> {
    const urls = referencedImageUrls(markdown).filter((url) => {
      if (!this.imageTried.has(url)) {
        return true;
      }
      if (this.protocolValue !== "kitty") {
        return false;
      }
      const payload = this.kittyPayloads.get(url);
      return typeof payload === "string" && !this.kittyUploadQueued.has(url);
    });
    if (urls.length === 0) {
      return;
    }
    const concurrency = Math.min(5, urls.length);
    let nextIndex = 0;
    const worker = async (): Promise<void> => {
      for (;;) {
        if (tab.closed || tab.navigationVersion !== requestVersion) {
          return;
        }
        const url = urls[nextIndex];
        nextIndex += 1;
        if (url === undefined) {
          return;
        }
        await this.loadImageAsset(url);
        if (tab.closed || tab.navigationVersion !== requestVersion) {
          return;
        }
        if (this.protocolValue === "kitty") {
          this.ensureKittyUpload(url);
        }
      }
    };
    await Promise.all(Array.from({ length: concurrency }, () => worker()));
  }

  /**
   * All displayed page images are prefetched during navigation. Kept as a
   * no-op compatibility hook for the terminal loop: scrolling never fetches
   * images or rebuilds the document.
   */
  async loadVisibleImages(): Promise<void> {
    return;
  }

  advanceMarquee(): boolean {
    if (this.settingsValue.reducedMotion) {
      return false;
    }
    return this.tabBar.advanceMarquee(this.tabList, this.activeTabIndex);
  }

  /** Advance the marquee by elapsed time; returns true when the offset moved. */
  tickMarquee(elapsedMs: number): boolean {
    if (this.settingsValue.reducedMotion) {
      return false;
    }
    return this.tabBar.tickMarquee(this.tabList, this.activeTabIndex, elapsedMs);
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
      const theme = this.activeTheme;
      const thumb = theme.colored
        ? `\x1b[1m${paintRole(theme, "focus", "┃")}\x1b[22m`
        : "\x1b[1m┃\x1b[22m";
      const track = theme.colored
        ? `\x1b[2m${paintRole(theme, "border", "│")}\x1b[22m`
        : "\x1b[2m│\x1b[22m";
      rows[CONTENT_ROW + i] = {
        ...row,
        bar: isThumb ? thumb : track,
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
      case "settings":
        return [
          "↑↓ rows · PgUp/PgDn · Home/End · ←→ change · Enter/Space activate · Esc close",
          "↑↓ rows · ←→ change · Enter activate · Esc close",
        ];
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
    const theme = this.activeTheme;
    const dimOpen = theme.colored ? `\x1b[2m${theme.roles.secondary.open}` : "\x1b[2m";
    const dimClose = theme.colored ? `${theme.roles.secondary.close}\x1b[22m` : "\x1b[22m";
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
      const promptPlain = `/${stripControlChars(this.inputValue)}█`;
      const prompt = theme.colored ? paintRole(theme, "brand", promptPlain) : promptPlain;
      const hintBudget = Math.max(1, budget - promptPlain.length - 3);
      const hint = chosenHint.length <= hintBudget ? chosenHint : shortest;
      left = ` ${prompt} · ${dimOpen}${hint}${dimClose}`;
    } else {
      let msgPart = "";
      if (msg.length > 0) {
        const room = budget - chosenHint.length - 3;
        if (room >= 6) {
          const truncated = truncate(msg, room);
          msgPart = `${theme.colored ? paintRole(theme, "foreground", truncated) : truncated} · `;
        }
      }
      left = ` ${msgPart}${dimOpen}${chosenHint}${dimClose}`;
    }
    const leftPlain = stripAnsiText(left);
    const gap = Math.max(1, this.width - leftPlain.length - meta.length);
    const metaStyled = theme.colored ? paintRole(theme, "brand", meta) : `\x1b[2m${meta}\x1b[22m`;
    const line = ansiTruncate(`${left}${" ".repeat(gap)}${metaStyled}`, this.width);
    if (theme.roles.surface.open.length > 0) {
      return `${theme.roles.surface.open}${line}${theme.roles.surface.close}`;
    }
    return line;
  }

  private paintDim(text: string): string {
    const theme = this.activeTheme;
    return theme.colored
      ? `\x1b[2m${paintRole(theme, "secondary", text)}\x1b[22m`
      : `\x1b[2m${text}\x1b[22m`;
  }

  private paintHover(text: string): string {
    return `\x1b[1;7m${paintRole(this.activeTheme, "focus", text)}\x1b[0m`;
  }

  private toolbarButton(glyph: string, enabled: boolean, hovered: boolean): string {
    const raw = ` ${glyph}  `;
    if (!enabled) {
      return this.paintDim(raw);
    }
    if (hovered) {
      return this.paintHover(raw);
    }
    return paintRole(this.activeTheme, "foreground", raw);
  }

  private topBarLayout(tab: Tab): TopBarLayout {
    const width = this.width;
    const settingsWidth = 1;
    const settingsStart = width - settingsWidth;
    const settings = {
      text: SETTINGS_ICON,
      start: settingsStart,
      end: width,
    };
    const navEnd = NAV_URL_START;
    let right = settingsStart;
    if (right > navEnd) {
      right -= 1;
    }
    const siteName = siteNameForUrl(tab.url);
    let site: TopBarLayout["site"] = null;
    if (siteName.length > 0 && right > navEnd) {
      const available = right - navEnd;
      const control = `${HOME_ICON} ${siteName}`;
      const visible = available >= control.length ? control : control.slice(0, available).trimEnd();
      if (visible.length > 0) {
        site = { text: visible, start: right - visible.length, end: right };
        right = site.start;
        if (right > navEnd) {
          right -= 1;
        }
      }
    }
    const counterText = `[${this.activeTabIndex + 1}/${this.tabList.length}]`;
    let counter: TopBarLayout["counter"] = null;
    if (right - navEnd >= counterText.length) {
      const start = right - counterText.length;
      counter = { text: counterText, start, end: right };
      right = start;
      if (right > navEnd) {
        right -= 1;
      }
    }
    const middleWidth = Math.max(0, right - NAV_URL_START);
    return {
      middleWidth,
      site,
      counter,
      settings,
      backEnabled: tab.historyIndex > 0,
      forwardEnabled: tab.historyIndex >= 0 && tab.historyIndex < tab.history.length - 1,
      reloadEnabled: tab.url.length > 0,
    };
  }

  private toolbarControlAt(
    layout: TopBarLayout,
    row: number,
    column: number,
  ): ToolbarControl | null {
    if (row !== 0 || this.modeValue === "image") {
      return null;
    }
    if (column >= NAV_BACK_START && column < NAV_BACK_START + NAV_BUTTON_WIDTH) {
      return layout.backEnabled ? "back" : null;
    }
    if (column >= NAV_FORWARD_START && column < NAV_FORWARD_START + NAV_BUTTON_WIDTH) {
      return layout.forwardEnabled ? "forward" : null;
    }
    if (column >= NAV_RELOAD_START && column < NAV_RELOAD_START + NAV_BUTTON_WIDTH) {
      return layout.reloadEnabled ? "reload" : null;
    }
    if (layout.site !== null && column >= layout.site.start && column < layout.site.end) {
      return "site";
    }
    if (column >= layout.settings.start && column < layout.settings.end) {
      return "settings";
    }
    return null;
  }

  private navigateSiteRoot(): void {
    const tab = this.tab;
    const root = siteRootForUrl(tab.url);
    if (root === null) {
      return;
    }
    this.enqueueTab(tab, () => this.navigate(tab, root, { push: true }));
  }

  private openSettings(): void {
    this.selection = null;
    this.message = "";
    this.modeValue = "settings";
    this.settingsEditing = false;
    this.settingsEditValue = "";
    this.settingsSelected = 0;
    this.settingsScroll = 0;
    this.settingsRowActions.clear();
  }

  private closeSettings(): void {
    this.settingsEditing = false;
    if (this.modeValue === "settings") {
      this.modeValue = "normal";
    }
  }

  private updateSettings(patch: Partial<SettingsState>, persist = true): void {
    const previous = this.settingsValue;
    const normalized = normalizeSettings({ ...previous, ...patch });
    this.settingsValue = normalized;
    this.config = effectiveConfig(this.baseConfig, normalized);
    if (persist) {
      saveSettings(normalized, this.env, this.home);
    }
    if (previous.lineWidth !== normalized.lineWidth || previous.images !== normalized.images) {
      this.reflowTabs();
    }
  }

  private currentSettingRow(): SettingRow | undefined {
    const rows = settingsRows(this.settingsValue, this.activeTheme.name);
    this.settingsSelected = Math.max(0, Math.min(this.settingsSelected, rows.length - 1));
    return rows[this.settingsSelected];
  }

  private runSettingAction(id: SettingId): void {
    if (id === "clearCache") {
      clearCache(resolveStateDir(this.env, this.home));
      this.message = "Cache cleared";
      return;
    }
    if (id === "clearHistory") {
      clearHistory(this.env, this.home);
      this.historyEntries = [];
      for (const tab of this.tabList) {
        if (tab.url.length > 0) {
          const snapshot = tab.historySnapshots[tab.historyIndex];
          tab.history = [tab.url];
          tab.historySnapshots = snapshot === undefined ? [] : [snapshot];
          tab.historyIndex = 0;
        } else {
          tab.history = [];
          tab.historySnapshots = [];
          tab.historyIndex = -1;
        }
      }
      this.message = "History cleared";
      return;
    }
    if (id === "clearBookmarks") {
      clearBookmarks(this.env, this.home);
      this.bookmarks = [];
      this.message = "Bookmarks cleared";
      return;
    }
    if (id === "clearSession") {
      clearSession(this.env, this.home);
      this.tabList.splice(0, this.tabList.length, blankTab());
      this.activeTabIndex = 0;
      this.selection = null;
      this.modal = null;
      this.message = "Session cleared";
      return;
    }
    clearSettings(this.env, this.home);
    this.settingsValue = defaultSettings(this.baseConfig);
    this.config = effectiveConfig(this.baseConfig, this.settingsValue);
    this.settingsEditing = false;
    this.settingsEditValue = "";
    this.settingsSelected = 0;
    this.settingsScroll = 0;
    this.reflowTabs();
    this.message = "Settings reset";
  }

  private adjustSetting(id: SettingId, direction: number): void {
    const delta = direction === 0 ? 1 : direction;
    if (id === "theme") {
      const next = cycleChoice(themeChoices(), this.settingsValue.theme, delta);
      this.updateSettings({ theme: next });
      return;
    }
    if (id === "lineWidth") {
      const next = cycleChoice(LINE_WIDTH_CHOICES, this.settingsValue.lineWidth, delta);
      this.updateSettings({ lineWidth: next });
      return;
    }
    if (id === "reducedMotion") {
      this.updateSettings({ reducedMotion: !this.settingsValue.reducedMotion });
      return;
    }
    if (id === "images") {
      const next = cycleChoice(IMAGE_CHOICES, this.settingsValue.images, delta);
      this.updateSettings({ images: next });
      return;
    }
    if (id === "restoreSession") {
      this.updateSettings({ restoreSession: !this.settingsValue.restoreSession });
      return;
    }
    if (id === "startPage") {
      if (direction === 0) {
        this.settingsEditing = true;
        this.settingsEditValue =
          this.settingsValue.startPage === "blank" ? "" : this.settingsValue.startPage;
      }
      return;
    }
    if (id === "searchEngine") {
      const next = cycleChoice(SEARCH_ENGINE_CHOICES, this.settingsValue.searchEngine, delta);
      this.updateSettings({ searchEngine: next });
      return;
    }
    if (id === "headless") {
      this.updateSettings({ headless: !this.settingsValue.headless });
      return;
    }
    if (id === "mirror") {
      this.updateSettings({ mirror: !this.settingsValue.mirror });
      return;
    }
    if (id === "timeoutPreset") {
      const next = cycleChoice(TIMEOUT_CHOICES, this.settingsValue.timeoutPreset, delta);
      this.updateSettings({ timeoutPreset: next });
      return;
    }
    if (id === "rateLimitPreset") {
      const next = cycleChoice(RATE_LIMIT_CHOICES, this.settingsValue.rateLimitPreset, delta);
      this.updateSettings({ rateLimitPreset: next });
      return;
    }
    if (id === "cacheTtlPreset") {
      const next = cycleChoice(CACHE_TTL_CHOICES, this.settingsValue.cacheTtlPreset, delta);
      this.updateSettings({ cacheTtlPreset: next });
      return;
    }
    if (direction === 0) {
      this.runSettingAction(id);
    }
  }

  private handleSettingsEditingKey(key: Key): void {
    if (key.name === "esc") {
      this.settingsEditing = false;
      return;
    }
    if (key.name === "enter") {
      this.settingsEditing = false;
      this.updateSettings({ startPage: this.settingsEditValue });
      this.message = "Start page updated";
      return;
    }
    if (key.name === "backspace") {
      this.settingsEditValue = this.settingsEditValue.slice(0, -1);
      return;
    }
    if (key.name === "char") {
      this.settingsEditValue += key.char;
    }
  }

  private handleSettingsKey(key: Key): void {
    if (this.settingsEditing) {
      this.handleSettingsEditingKey(key);
      return;
    }
    if (key.name === "esc") {
      this.closeSettings();
      return;
    }
    const rows = settingsRows(this.settingsValue, this.activeTheme.name);
    const count = rows.length;
    if (count === 0) {
      return;
    }
    const page = Math.max(1, this.viewportRows() - 2);
    if (key.name === "up" || (key.name === "char" && key.char === "k")) {
      this.settingsSelected = Math.max(0, this.settingsSelected - 1);
      return;
    }
    if (key.name === "down" || (key.name === "char" && key.char === "j")) {
      this.settingsSelected = Math.min(count - 1, this.settingsSelected + 1);
      return;
    }
    if (key.name === "page-up") {
      this.settingsSelected = Math.max(0, this.settingsSelected - page);
      return;
    }
    if (key.name === "page-down") {
      this.settingsSelected = Math.min(count - 1, this.settingsSelected + page);
      return;
    }
    if (key.name === "home") {
      this.settingsSelected = 0;
      return;
    }
    if (key.name === "end") {
      this.settingsSelected = count - 1;
      return;
    }
    if (key.name === "tab") {
      this.settingsSelected = (this.settingsSelected + 1) % count;
      return;
    }
    if (key.name === "shift-tab") {
      this.settingsSelected = (this.settingsSelected - 1 + count) % count;
      return;
    }
    const row = this.currentSettingRow();
    if (row === undefined) {
      return;
    }
    if (key.name === "left" || (key.name === "char" && key.char === "h")) {
      this.adjustSetting(row.id, -1);
      return;
    }
    if (key.name === "right" || (key.name === "char" && (key.char === "l" || key.char === "t"))) {
      this.adjustSetting(row.id, 1);
      return;
    }
    if (key.name === "enter" || (key.name === "char" && key.char === " ")) {
      this.adjustSetting(row.id, 0);
      return;
    }
    if (key.name === "char" && /^[123]$/.test(key.char)) {
      const theme = themeChoices()[Number(key.char) - 1];
      if (theme !== undefined) {
        this.updateSettings({ theme });
      }
    }
  }

  private handleSettingsClick(row: number, column: number): void {
    if (this.settingsEditing) {
      return;
    }
    const layout = this.topBarLayout(this.tab);
    if (row === 0 && column >= layout.settings.start && column < layout.settings.end) {
      this.closeSettings();
      return;
    }
    const id = this.settingsRowActions.get(row);
    if (id === undefined) {
      this.closeSettings();
      return;
    }
    const rows = settingsRows(this.settingsValue, this.activeTheme.name);
    const index = rows.findIndex((candidate) => candidate.id === id);
    if (index >= 0) {
      this.settingsSelected = index;
    }
    this.adjustSetting(id, 0);
  }

  private renderSettingsRows(viewport: number, indent: string, theme: Theme): ScreenRow[] {
    const result = renderSettingsRows({
      viewport,
      contentWidth: this.contentWidth(),
      firstRow: CONTENT_ROW,
      indent,
      theme,
      settings: this.settingsValue,
      selected: this.settingsSelected,
      scroll: this.settingsScroll,
      editing: this.settingsEditing,
      editValue: this.settingsEditValue,
    });
    this.settingsSelected = result.selected;
    this.settingsScroll = result.scroll;
    this.settingsRowActions.clear();
    for (const [row, id] of result.actions) {
      this.settingsRowActions.set(row, id);
    }
    return result.rows;
  }

  private addressRow(tab: Tab): string {
    const theme = this.activeTheme;
    const layout = this.topBarLayout(tab);
    const safeUrl = stripControlChars(tab.url);
    const safeTitle = stripControlChars(tab.title);
    const back = this.toolbarButton("←", layout.backEnabled, this.hoveredControl === "back");
    const forward = this.toolbarButton(
      "→",
      layout.forwardEnabled,
      this.hoveredControl === "forward",
    );
    const reload = this.toolbarButton("↻", layout.reloadEnabled, this.hoveredControl === "reload");
    let content: string;
    if (this.modeValue === "address") {
      const safeInput = stripControlChars(this.inputValue);
      const shown = this.addressSelectAll ? `\x1b[7m${safeInput}\x1b[27m` : safeInput;
      const prompt = theme.colored ? paintRole(theme, "brand", ">") : ">";
      content = `${prompt} ${shown}█`;
    } else {
      const label = safeUrl.length > 0 ? safeUrl : "about:blank";
      const labelStyled = theme.colored ? paintRole(theme, "foreground", label) : label;
      const url = this.modeValue === "normal" ? `\x1b[1m${labelStyled}\x1b[22m` : labelStyled;
      const title =
        safeTitle.length > 0
          ? theme.colored
            ? ` ${paintRole(theme, "secondary", `— ${safeTitle}`)}`
            : `\x1b[2m — ${safeTitle}\x1b[22m`
          : "";
      content = `${url}${title}`;
    }
    const onSurface = (text: string): string =>
      text.length > 0 ? paintRole(theme, "surface", text) : "";
    let middle = layout.middleWidth > 0 ? ansiTruncate(content, layout.middleWidth) : "";
    const middlePlain = stripAnsiText(middle);
    if (middlePlain.length < stripAnsiText(content).length) {
      middle += "\x1b[0m";
    }
    const middleStyled = onSurface(middle);
    const middlePadStyled = onSurface(
      " ".repeat(Math.max(0, layout.middleWidth - middlePlain.length)),
    );
    let row = `${onSurface(back)}${onSurface(forward)}${onSurface(reload)}${middleStyled}${middlePadStyled}`;
    let cursor = NAV_URL_START + layout.middleWidth;
    const segments: Array<{ start: number; end: number; text: string }> = [];
    if (layout.counter !== null) {
      segments.push({
        start: layout.counter.start,
        end: layout.counter.end,
        text: paintRole(theme, "secondary", layout.counter.text),
      });
    }
    if (layout.site !== null) {
      segments.push({
        start: layout.site.start,
        end: layout.site.end,
        text:
          this.hoveredControl === "site"
            ? this.paintHover(layout.site.text)
            : paintRole(theme, "brand", layout.site.text),
      });
    }
    segments.push({
      start: layout.settings.start,
      end: layout.settings.end,
      text:
        this.hoveredControl === "settings"
          ? this.paintHover(layout.settings.text)
          : paintRole(theme, "brand", layout.settings.text),
    });
    segments.sort((a, b) => a.start - b.start);
    for (const segment of segments) {
      if (segment.start > cursor) {
        row += onSurface(" ".repeat(segment.start - cursor));
      }
      row += onSurface(segment.text);
      cursor = Math.max(cursor, segment.end);
    }
    if (cursor < this.width) {
      row += onSurface(" ".repeat(this.width - cursor));
    }
    return row;
  }

  private ruleLine(width: number): string {
    const dashes = "─".repeat(width);
    const theme = this.activeTheme;
    return theme.colored
      ? `\x1b[2m${paintRole(theme, "border", dashes)}\x1b[22m`
      : `\x1b[2m${dashes}\x1b[22m`;
  }

  private viewportContent(tab: Tab, firstRow: number): ScreenRow[] {
    const viewport = this.viewportRows();
    const indent = " ".repeat(MARGIN);
    const theme = this.activeTheme;
    if (this.modeValue === "settings") {
      return this.renderSettingsRows(viewport, indent, theme);
    }
    if (this.modeValue === "bookmarks") {
      const lines = [
        "Bookmarks (esc to close)",
        "",
        ...this.bookmarks.map(
          (bookmark, index) =>
            `${index + 1}. ${stripControlChars(bookmark.title)} — ${stripControlChars(bookmark.url)}`,
        ),
      ];
      return lines.slice(0, viewport).map((text, index) => {
        const styled = theme.colored
          ? paintRole(theme, index === 0 ? "brand" : "foreground", text)
          : text;
        return { text: lineIndent(indent, styled), image: null };
      });
    }
    if (this.modeValue === "help") {
      return HELP_LINES.slice(0, viewport).map((text, index) => {
        const styled = theme.colored
          ? paintRole(theme, index === 0 ? "brand" : "foreground", text)
          : text;
        return { text: lineIndent(indent, styled), image: null };
      });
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
          text: `${indent}${this.ruleLine(this.contentWidth())}`,
          image: null,
        });
        continue;
      }
      const focusedImage =
        line.image !== null && line.linkIndex !== undefined && tab.focusedLink === line.linkIndex;
      const textForLine =
        focusedImage && line.image !== null ? placeholderFor(line.image) : line.text;
      const search =
        tab.search.length > 0 ? { query: tab.search, active: docIndex === activeLine } : undefined;
      const selectionRange = this.selectionRangeFor(docIndex);
      const styled = renderLineWithHits(textForLine, {
        style: line.style,
        links: tab.links,
        theme,
        ...(search === undefined ? {} : { search }),
        ...(selectionRange === undefined ? {} : { selection: selectionRange }),
        ...(tab.focusedLink === null ? {} : { focusedLink: tab.focusedLink }),
        ...(focusedImage ? { focusedImage: true } : {}),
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
      let rowImage: string | null = null;
      let overlay = false;
      const region = this.sideImageRegion(tab, docIndex);
      if (region !== null) {
        const firstVisibleDoc = Math.max(tab.scroll, region.anchor);
        if (docIndex === firstVisibleDoc) {
          const hiddenRows = firstVisibleDoc - region.anchor;
          const imageOffset = firstVisibleDoc - tab.scroll;
          const startRow = CONTENT_ROW + imageOffset;
          const available = Math.max(0, this.height - 2 - startRow);
          let visibleRows = Math.min(region.rows - hiddenRows, viewport - imageOffset, available);
          if (this.protocolValue !== "kitty" && (hiddenRows > 0 || visibleRows < region.rows)) {
            visibleRows = 0;
          }
          if (visibleRows > 0) {
            if (!region.focused) {
              for (let offset = 0; offset < visibleRows; offset += 1) {
                const screenRow = startRow + offset;
                if (screenRow < this.height - 2) {
                  this.imageHits.set(screenRow, {
                    image: region.image,
                    colStart: MARGIN,
                    colEnd: MARGIN + region.cols,
                  });
                }
              }
              const sequence = region.focused
                ? null
                : this.inlineImageEscape(
                    region.image.url,
                    region.cols,
                    region.rows,
                    hiddenRows,
                    visibleRows,
                  );
              if (sequence !== null) {
                rowImage = sequence;
                overlay = true;
              }
            }
          }
        }
      } else if (line.image !== null) {
        this.imageHits.set(firstRow + i, {
          image: line.image,
          colStart: 0,
          colEnd: this.width,
        });
        if (!focusedImage && this.settingsValue.images !== "off") {
          rowImage = this.imageEscapes.get(line.image.url) ?? null;
        }
      }
      rows.push({
        text: lineIndent(indent, styled.text),
        image: rowImage,
        ...(rowImage !== null ? { col: MARGIN + 1 } : {}),
        ...(rowImage !== null && overlay ? { overlay: true } : {}),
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
    const theme = this.activeTheme;
    const modalAlt = stripControlChars(modal.alt);
    const title = ` ${modalAlt.length > 0 ? modalAlt : "image"} — Esc o click fuori per chiudere`;
    const titleStyled = theme.colored
      ? `\x1b[1m${paintRole(theme, "brand", title)}\x1b[22m`
      : title;
    rows[0] = {
      text: theme.colored ? ansiTruncate(titleStyled, this.width) : truncate(title, this.width),
      image: null,
    };
    const footer = ` ${stripControlChars(modal.url)}`;
    const footerStyled = theme.colored ? paintRole(theme, "secondary", footer) : footer;
    rows[height - 1] = {
      text: theme.colored ? ansiTruncate(footerStyled, this.width) : truncate(footer, this.width),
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
        this.settingsValue.images === "off"
          ? " Images are disabled in settings — Esc closes"
          : this.protocolValue === "none"
            ? " Inline images are not supported by this terminal — Esc closes"
            : " Image could not be loaded — Esc closes";
      const label = modal.failed ? failure : " Loading image…";
      rows[middle] = {
        text: theme.colored ? paintRole(theme, modal.failed ? "error" : "secondary", label) : label,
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
      {
        text: this.tabBar.render(
          this.tabList,
          this.activeTabIndex,
          this.width,
          {
            index: this.hoveredTabIndex,
            close: this.hoveredClose,
            plus: this.hoveredPlus,
          },
          this.activeTheme,
        ),
        image: null,
      },
      { text: this.ruleLine(this.width), image: null },
    ];
    rows.push(...this.viewportContent(tab, CONTENT_ROW));
    while (rows.length < height - 2) {
      rows.push({ text: "", image: null });
    }
    this.applyScrollbar(rows);
    rows.push({ text: this.ruleLine(this.width), image: null });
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
