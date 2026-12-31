import { homedir } from "node:os";
import { type ScrynetConfig, validateSiteOverrides } from "../config/config.js";
import { resolveStateDir } from "../config/paths.js";
import type { ExportFormat } from "../export/formats.js";
import type { FeedLink } from "../extract/feed.js";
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
import { stringWidth } from "../render/width.js";
import { stripControlChars } from "../sanitize.js";
import {
  addReadLater,
  appendHistory,
  type Bookmark,
  bookmarkFolders,
  CACHE_TTL_CHOICES,
  clearBookmarks,
  clearHistory,
  clearSession,
  clearSettings,
  defaultSettings,
  deleteBookmark,
  deleteHistoryEntry,
  effectiveConfig,
  exportBookmarksHtml,
  exportBookmarksJson,
  filterBookmarks,
  filterHistory,
  type HistoryEntry,
  IMAGE_CHOICES,
  LINE_WIDTH_CHOICES,
  loadBookmarks,
  loadHistory,
  loadReadLater,
  loadSettings,
  mergeBookmarks,
  moveBookmark,
  normalizeSettings,
  parseBookmarksHtml,
  parseBookmarksJson,
  RATE_LIMIT_CHOICES,
  READER_MODE_CHOICES,
  type ReadLaterEntry,
  removeReadLater,
  renameBookmark,
  SEARCH_ENGINE_CHOICES,
  type SessionState,
  type SessionTab,
  type SettingsState,
  saveBookmarks,
  saveHistory,
  saveReadLater,
  saveSession,
  saveSettings,
  TIMEOUT_CHOICES,
  toggleBookmark,
} from "../state/state.js";
import { paintRole, resolveTheme, type Theme, type ThemeName } from "../theme.js";
import { openTextExternal } from "./editor.js";
import { defaultWriteExport } from "./export.js";
import { openInBrowser } from "./external.js";
import { actionForKey, type KeyAction, resolveKeymap, validateKeymap } from "./keymap.js";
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
import { buildStartPage, isStartUrl } from "./start.js";
import { type AddressSuggestion, addressSuggestions } from "./suggestions.js";
import { TabBar } from "./tabbar.js";
import {
  ansiTruncate,
  applyInverseRange,
  lineIndent,
  stripAnsiText,
  trailingIncompleteEscape,
  truncate,
} from "./text.js";

export type AppMode =
  | "normal"
  | "address"
  | "search"
  | "palette"
  | "bookmarks"
  | "readlater"
  | "history"
  | "help"
  | "image"
  | "settings";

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
  readonly private: boolean;
  readonly feeds: readonly FeedLink[];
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
  readonly imagesSetting?: "auto" | "off";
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
  private: boolean;
  imagesSetting: "auto" | "off";
  feeds: FeedLink[];
}

interface PaletteItem {
  readonly label: string;
  readonly hint: string;
  readonly run: () => void | Promise<void>;
}

interface BookmarkEditState {
  readonly kind: "rename" | "folder";
  readonly value: string;
}

export interface AppOptions {
  readonly config: ScrynetConfig;
  readonly clipboard?: (text: string) => void;
  readonly clipboardReader?: () => void;
  readonly opener?: (url: string) => void | Promise<void>;
  readonly externalRunner?: (
    command: string,
    args: readonly string[],
    input?: string,
  ) => void | Promise<void>;
  readonly env?: NodeJS.ProcessEnv;
  readonly home?: string;
  readonly width?: number;
  readonly height?: number;
  readonly loadPageImpl?: (url: string, config: ScrynetConfig) => Promise<LoadedPage>;
  readonly fetchImageImpl?: (url: string, config: ScrynetConfig) => Promise<Uint8Array>;
  readonly protocol?: ImageProtocol;
  readonly now?: () => number;
  readonly writeExport?: (
    markdown: string,
    title: string,
    format?: ExportFormat,
    url?: string,
  ) => string;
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
  "⌂            site root (click home icon or site name)",
  "s            settings: appearance, content, reading, network, data, privacy (top-right ⚙)",
  "o            open URL (history/bookmark suggestions, Tab accept, ↑↓ select)",
  "Ctrl-K       command palette: actions, history, bookmarks, themes, data clears",
  "/ Ctrl-F     find bar: live search, match counter, Enter confirm, n/N wrap, Esc clear",
  "j/k d/u g/G  scroll line / page / top / bottom",
  "b/f          back / forward",
  "r            reload · R toggle reader/full page mode",
  "m            toggle bookmark · v bookmarks manager (filter/rename/folder/delete)",
  "H            history manager (filter/open/delete)",
  "↑↓ PgUp/PgDn  settings rows · ←→ change · Enter/Space activate · Esc close",
  "⌂            site root (click home icon or site name)",
  "E            export markdown (palette: export Markdown / HTML / EPUB)",
  "L / l        save or remove read later / open read later offline list",
  "y / O        copy focused link URL / open focused link in system browser",
  "C / c        focus next code/table block / copy focused or visible block",
  "Tab/S-Tab    focus next / previous link",
  "Enter        open focused link (or 1-9 numbered link)",
  "P            new private tab (no history, cache or session persistence)",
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

function blankTab(privateMode = false): Tab {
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
    private: privateMode,
    imagesSetting: "auto",
    feeds: [],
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
  private readonly writeExport: (
    markdown: string,
    title: string,
    format?: ExportFormat,
    url?: string,
  ) => string;
  private readonly clipboard: (text: string) => void;
  private readonly clipboardReader: () => void;
  private readonly opener: ((url: string) => void | Promise<void>) | undefined;
  private readonly externalRunner:
    | ((command: string, args: readonly string[], input?: string) => void | Promise<void>)
    | undefined;
  private keymap: Record<KeyAction, string>;
  private paletteQuery = "";
  private paletteIndex = 0;
  private readonly paletteRowItems = new Map<number, number>();
  private suggestions: AddressSuggestion[] = [];
  private suggestionIndex = -1;
  private bookmarkQuery = "";
  private bookmarkFolder: string | null = null;
  private bookmarkSelected = 0;
  private bookmarkEdit: BookmarkEditState | null = null;
  private readonly bookmarkRowActions = new Map<number, number>();
  private readonly suggestionRowActions = new Map<number, number>();
  private historyQuery = "";
  private historySelected = 0;
  private readonly historyRowActions = new Map<number, number>();
  private readonly readLaterRowActions = new Map<number, number>();
  private readLaterEntries: ReadLaterEntry[];
  private readLaterSelected = 0;
  private focusedBlockIndex = -1;
  private pendingConfirmAction: SettingId | null = null;
  private hoveredLink: number | null = null;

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
  private readonly imageTimedOut = new Set<string>();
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
    this.fetchImageImpl =
      options.fetchImageImpl ??
      ((url, config) => fetchImage(url, config, { env: this.env, home: this.home, now: this.now }));
    this.protocolValue = options.protocol ?? "none";
    this.now = options.now ?? Date.now;
    this.writeExport = options.writeExport ?? defaultWriteExport;
    this.clipboard = options.clipboard ?? (() => {});
    this.clipboardReader = options.clipboardReader ?? (() => {});
    this.opener = options.opener;
    this.externalRunner = options.externalRunner;
    this.keymap = resolveKeymap(this.settingsValue.keymap);
    this.bookmarks = loadBookmarks(this.env, this.home);
    this.historyEntries = loadHistory(this.env, this.home);
    this.readLaterEntries = loadReadLater(this.env, this.home);
    this.tabList[0] = blankTab();
    this.tabList[0].imagesSetting = this.settingsValue.images;
  }

  get mode(): AppMode {
    return this.modeValue;
  }

  get input(): string {
    return this.inputValue;
  }

  get status(): string {
    if (this.modeValue === "search") {
      const count =
        this.tab.matches.length > 0
          ? ` (${this.tab.matchIndex + 1}/${this.tab.matches.length})`
          : "";
      return `/ ${this.inputValue}${count}`;
    }
    return this.message;
  }

  get linkPreview(): string | null {
    return this.linkPreviewUrl();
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
        tab.doc = this.buildTabDocument(tab.markdown, tab.images, tab.imagesSetting);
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
    if (this.settingsValue.screenReader) {
      return 1;
    }
    return Math.max(1, this.height - 6);
  }

  private imageRows(imagesSetting: "auto" | "off" = this.settingsValue.images): number {
    if (this.settingsValue.screenReader) {
      return 0;
    }
    return this.protocolValue === "none" || imagesSetting === "off" ? 0 : IMAGE_ROWS;
  }

  private buildTabDocument(
    markdown: string,
    images: readonly PageImage[],
    imagesSetting: "auto" | "off" = this.settingsValue.images,
  ): DocLine[] {
    const effectiveImages = this.settingsValue.screenReader ? "off" : imagesSetting;
    const imagesOff = effectiveImages === "off";
    return buildDocument(markdown, this.contentWidth(), imagesOff ? [] : images, {
      imageRows: this.imageRows(imagesSetting),
      ...(imagesOff ? { imageBoxes: new Map() } : { imageBoxes: this.imageBoxes }),
    });
  }

  private reflowTabs(): void {
    for (const tab of this.tabList) {
      if (tab.markdown.length > 0) {
        tab.doc = this.buildTabDocument(tab.markdown, tab.images, tab.imagesSetting);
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
    let hasPrivate = false;
    this.tabList.forEach((tab, index) => {
      if (tab.private) {
        hasPrivate = true;
        return;
      }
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
    if (saved.length === 0 && hasPrivate) {
      return;
    }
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
      tab.private = false;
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

  private loadStartPage(tab: Tab, options: { push: boolean; historyIndex?: number }): void {
    if (tab.closed) {
      return;
    }
    tab.navigationVersion += 1;
    tab.loading = false;
    tab.loadingUrl = "";
    tab.spinnerIndex = 0;
    const content = buildStartPage(this.bookmarks, this.historyEntries);
    tab.imagesSetting = this.settingsValue.images;
    const doc = this.buildTabDocument(content.markdown, [], tab.imagesSetting);
    if (this.tab === tab) {
      this.selection = null;
    }
    tab.focusedLink = null;
    this.focusedBlockIndex = -1;
    tab.url = "scrynet://start";
    tab.title = content.title;
    tab.markdown = content.markdown;
    tab.doc = doc;
    tab.scroll = 0;
    tab.search = "";
    tab.matches = [];
    tab.matchIndex = 0;
    tab.links = content.links;
    tab.images = [];
    tab.feeds = [];
    tab.source = undefined;
    tab.fromCache = false;
    tab.notice = "";
    if (this.tab === tab) {
      this.message = "";
    }
    const snapshot: TabSnapshot = {
      url: tab.url,
      title: tab.title,
      markdown: tab.markdown,
      links: [...tab.links],
      images: [],
      scroll: 0,
      source: undefined,
      fromCache: false,
    };
    if (options.historyIndex !== undefined) {
      tab.historyIndex = options.historyIndex;
      tab.historySnapshots[tab.historyIndex] = snapshot;
    } else if (options.push) {
      tab.history = tab.history.slice(0, tab.historyIndex + 1);
      tab.historySnapshots = tab.historySnapshots.slice(0, tab.historyIndex + 1);
      tab.history.push(tab.url);
      tab.historySnapshots.push(snapshot);
      tab.historyIndex = tab.history.length - 1;
    } else if (tab.historyIndex >= 0) {
      tab.history[tab.historyIndex] = tab.url;
      tab.historySnapshots[tab.historyIndex] = snapshot;
    } else {
      tab.history.push(tab.url);
      tab.historySnapshots.push(snapshot);
      tab.historyIndex = tab.history.length - 1;
    }
    this.persistSession();
  }

  private async navigate(
    tab: Tab,
    rawUrl: string,
    options: { push: boolean; historyIndex?: number },
  ): Promise<void> {
    if (tab.closed) {
      return;
    }
    if (isStartUrl(rawUrl)) {
      this.loadStartPage(tab, options);
      return;
    }
    const preConfig = effectiveConfig(this.baseConfig, this.settingsValue, rawUrl);
    let normalized: string;
    try {
      normalized = sanitizeUrl(rawUrl, preConfig.trackingParams);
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
    const baseRequestConfig = effectiveConfig(this.baseConfig, this.settingsValue, normalized);
    const requestConfig: ScrynetConfig = tab.private
      ? { ...baseRequestConfig, privateMode: true }
      : baseRequestConfig;
    tab.imagesSetting = requestConfig.images;
    tab.loading = true;
    tab.loadingUrl = normalized;
    tab.spinnerIndex = 0;
    let loaded: LoadedPage;
    try {
      loaded = await this.loadPageImpl(normalized, requestConfig);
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
    if (this.protocolValue !== "none" && requestConfig.images !== "off") {
      await this.prefetchPageImages(tab, requestVersion, markdown, requestConfig);
      if (tab.closed || tab.navigationVersion !== requestVersion) {
        return;
      }
    }
    tab.loading = false;
    tab.loadingUrl = "";
    tab.spinnerIndex = 0;
    const doc = this.buildTabDocument(markdown, loaded.article.images, tab.imagesSetting);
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
    this.focusedBlockIndex = -1;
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
    tab.feeds = loaded.feeds === undefined ? [] : [...loaded.feeds];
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
      imagesSetting: tab.imagesSetting,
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
    if (!tab.private) {
      this.historyEntries = appendHistory(this.historyEntries, {
        url: loaded.url,
        title: tab.title,
        visitedAt: this.now(),
      });
      saveHistory(this.historyEntries, this.env, this.home);
    }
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
    tab.feeds = [];
    tab.source = snapshot.source;
    tab.fromCache = snapshot.fromCache;
    tab.imagesSetting = snapshot.imagesSetting ?? this.settingsValue.images;
    tab.doc = this.buildTabDocument(snapshot.markdown, snapshot.images, tab.imagesSetting);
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

  private newTab(privateMode = false): void {
    this.selection = null;
    this.hoveredControl = null;
    this.tabBar.reset();
    const created = blankTab(privateMode);
    created.imagesSetting = this.settingsValue.images;
    this.tabList.push(created);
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
      this.tabList[0].imagesSetting = this.settingsValue.images;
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

  private exportCurrent(format: ExportFormat = "md"): void {
    const tab = this.tab;
    if (tab.markdown.length === 0) {
      this.message = "Nothing to export";
      return;
    }
    const path = this.writeExport(tab.markdown, tab.title, format, tab.url);
    this.message = `Saved ${path}`;
  }

  /** Export the current page as markdown, HTML or EPUB. */
  exportPage(format: ExportFormat = "md"): string {
    const tab = this.tab;
    if (tab.markdown.length === 0) {
      throw new Error("Nothing to export");
    }
    const path = this.writeExport(tab.markdown, tab.title, format, tab.url);
    this.message = `Saved ${path}`;
    return path;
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
    if (isStartUrl(trimmed)) {
      return true;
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
    if (isStartUrl(trimmed)) {
      return trimmed;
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
      this.suggestions = [];
      this.suggestionIndex = -1;
      return;
    }
    if (key.name === "up" || key.name === "down") {
      if (this.suggestions.length > 0) {
        const delta = key.name === "down" ? 1 : -1;
        this.suggestionIndex =
          this.suggestionIndex < 0
            ? delta > 0
              ? 0
              : this.suggestions.length - 1
            : (this.suggestionIndex + delta + this.suggestions.length) % this.suggestions.length;
      }
      return;
    }
    if (key.name === "tab") {
      if (this.suggestions.length > 0) {
        const chosen = this.suggestions[Math.max(this.suggestionIndex, 0)];
        if (chosen !== undefined) {
          this.inputValue = chosen.url;
          this.addressSelectAll = false;
          this.suggestions = [];
          this.suggestionIndex = -1;
        }
      }
      return;
    }
    if (key.name === "enter") {
      const tab = this.tab;
      const chosen = this.suggestionIndex >= 0 ? this.suggestions[this.suggestionIndex] : undefined;
      const value = chosen?.url ?? this.inputValue;
      this.inputValue = "";
      this.addressSelectAll = false;
      this.suggestions = [];
      this.suggestionIndex = -1;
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
      this.suggestionIndex = -1;
      this.refreshSuggestions();
      return;
    }
    if (key.name === "char") {
      this.inputValue = this.addressSelectAll ? key.char : `${this.inputValue}${key.char}`;
      this.addressSelectAll = false;
      this.suggestionIndex = -1;
      this.refreshSuggestions();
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
      this.inputValue = "";
      this.modeValue = "normal";
      return;
    }
    if (key.name === "backspace") {
      this.inputValue = this.inputValue.slice(0, -1);
      this.applySearch(this.inputValue);
      return;
    }
    if (key.name === "char") {
      this.inputValue += key.char;
      this.applySearch(this.inputValue);
    }
  }

  private refreshSuggestions(): void {
    this.suggestions = addressSuggestions(this.inputValue, this.bookmarks, this.historyEntries);
    if (this.suggestions.length === 0) {
      this.suggestionIndex = -1;
    } else {
      this.suggestionIndex = Math.max(
        0,
        Math.min(this.suggestionIndex, this.suggestions.length - 1),
      );
    }
  }

  private openPalette(): void {
    this.selection = null;
    this.message = "";
    this.modeValue = "palette";
    this.paletteQuery = "";
    this.paletteIndex = 0;
  }

  private paletteItems(): PaletteItem[] {
    const items: PaletteItem[] = [
      {
        label: "Open URL",
        hint: "address bar",
        run: () => {
          this.modeValue = "address";
          this.inputValue = "";
          this.addressSelectAll = false;
          this.suggestionIndex = -1;
          this.refreshSuggestions();
        },
      },
      {
        label: "Search in page",
        hint: "find bar",
        run: () => this.openFind(),
      },
      {
        label: "History",
        hint: "manage history",
        run: () => this.openHistoryManager(),
      },
      {
        label: "Bookmarks",
        hint: "manage bookmarks",
        run: () => this.openBookmarksManager(),
      },
      {
        label: "Settings",
        hint: "appearance, content, network, data",
        run: () => this.openSettings(),
      },
      {
        label: "Help",
        hint: "keyboard reference",
        run: () => {
          this.modeValue = "help";
        },
      },
      {
        label: `Reader mode: ${this.settingsValue.readerMode}`,
        hint: "toggle reader/full page",
        run: () => this.toggleReaderMode(),
      },
      {
        label: "Private tab",
        hint: "no history, cache or session",
        run: () => this.newPrivateTab(),
      },
      {
        label: "Read later",
        hint: "save/remove current page offline",
        run: () => this.toggleReadLater(),
      },
      {
        label: "Read later list",
        hint: "open offline pages or remove them",
        run: () => this.openReadLaterList(),
      },
      {
        label: "Export Markdown",
        hint: "save .md",
        run: () => this.exportCurrent("md"),
      },
      {
        label: "Export HTML",
        hint: "save .html",
        run: () => this.exportCurrent("html"),
      },
      {
        label: "Export EPUB",
        hint: "save .epub",
        run: () => this.exportCurrent("epub"),
      },
      {
        label: "Copy code/table block",
        hint: "focused or visible block",
        run: () => this.copyBlockContent(),
      },
      {
        label: "Focus next code/table block",
        hint: "cycle blocks",
        run: () => this.focusNextBlock(),
      },
      {
        label: "Copy link URL",
        hint: "focused link",
        run: () => this.copyLinkUrl(),
      },
      {
        label: "Open in browser",
        hint: "system browser",
        run: () => void this.openExternalUrl(),
      },
      {
        label: "Open in editor",
        hint: "external $VISUAL/$EDITOR",
        run: () => void this.openExternalText("editor"),
      },
      {
        label: "Open in pager",
        hint: "external $PAGER",
        run: () => void this.openExternalText("pager"),
      },
      {
        label: "Clear cache",
        hint: "remove cached pages",
        run: () => this.runSettingAction("clearCache"),
      },
      {
        label: "Clear history",
        hint: "remove visited history",
        run: () => this.runSettingAction("clearHistory"),
      },
      {
        label: "Clear bookmarks",
        hint: "remove saved bookmarks",
        run: () => this.runSettingAction("clearBookmarks"),
      },
      {
        label: "Clear session",
        hint: "remove saved tabs",
        run: () => this.runSettingAction("clearSession"),
      },
    ];
    for (const theme of themeChoices()) {
      items.push({
        label: `Theme: ${theme}`,
        hint: "appearance",
        run: () => {
          this.updateSettings({ theme });
          this.message = `Theme: ${theme}`;
        },
      });
    }
    const history = [...this.historyEntries].reverse().slice(0, 40);
    for (const entry of history) {
      items.push({
        label: `History: ${entry.title || entry.url}`,
        hint: entry.url,
        run: () => {
          const tab = this.tab;
          this.enqueueTab(tab, () => this.navigate(tab, entry.url, { push: true }));
        },
      });
    }
    for (const bookmark of this.bookmarks) {
      items.push({
        label: `Bookmark: ${bookmark.title || bookmark.url}`,
        hint: bookmark.folder === undefined ? bookmark.url : `${bookmark.url} [${bookmark.folder}]`,
        run: () => {
          const tab = this.tab;
          this.enqueueTab(tab, () => this.navigate(tab, bookmark.url, { push: true }));
        },
      });
    }
    for (const feed of this.tab.feeds) {
      items.push({
        label: `Feed: ${feed.title}`,
        hint: feed.url,
        run: () => {
          const tab = this.tab;
          this.enqueueTab(tab, () => this.navigate(tab, feed.url, { push: true }));
        },
      });
    }
    return items;
  }

  private filteredPaletteItems(): PaletteItem[] {
    const items = this.paletteItems();
    const query = this.paletteQuery.trim().toLowerCase();
    if (query.length === 0) {
      return items;
    }
    const tokens = query.split(/\s+/).filter((token) => token.length > 0);
    return items.filter((item) => {
      const haystack = `${item.label} ${item.hint}`.toLowerCase();
      return tokens.every((token) => haystack.includes(token));
    });
  }

  private handlePaletteKey(key: Key): void {
    if (key.name === "esc" || key.name === "ctrl-k") {
      this.modeValue = "normal";
      return;
    }
    const items = this.filteredPaletteItems();
    if (key.name === "enter") {
      const item = items[this.paletteIndex];
      if (item === undefined) {
        this.modeValue = "normal";
        return;
      }
      this.modeValue = "normal";
      try {
        const result = item.run();
        if (result instanceof Promise) {
          void result.catch((error: unknown) => {
            this.message = `Error: ${error instanceof Error ? error.message : String(error)}`;
          });
        }
      } catch (error) {
        this.message = `Error: ${error instanceof Error ? error.message : String(error)}`;
      }
      return;
    }
    if (key.name === "up") {
      if (items.length > 0) {
        this.paletteIndex = (this.paletteIndex - 1 + items.length) % items.length;
      }
      return;
    }
    if (key.name === "down") {
      if (items.length > 0) {
        this.paletteIndex = (this.paletteIndex + 1) % items.length;
      }
      return;
    }
    if (key.name === "backspace") {
      this.paletteQuery = this.paletteQuery.slice(0, -1);
      this.paletteIndex = 0;
      return;
    }
    if (key.name === "char") {
      this.paletteQuery += key.char;
      this.paletteIndex = 0;
    }
  }

  private openBookmarksManager(): void {
    this.selection = null;
    this.message = "";
    this.modeValue = "bookmarks";
    this.bookmarkQuery = "";
    this.bookmarkFolder = null;
    this.bookmarkSelected = 0;
    this.bookmarkEdit = null;
  }

  private filteredBookmarksList(): Bookmark[] {
    return filterBookmarks(this.bookmarks, this.bookmarkQuery, this.bookmarkFolder);
  }

  private selectedBookmark(): Bookmark | undefined {
    const list = this.filteredBookmarksList();
    this.bookmarkSelected = Math.max(
      0,
      Math.min(this.bookmarkSelected, Math.max(0, list.length - 1)),
    );
    return list[this.bookmarkSelected];
  }

  private handleBookmarkEditKey(key: Key): void {
    const edit = this.bookmarkEdit;
    if (edit === null) {
      return;
    }
    if (key.name === "esc") {
      this.bookmarkEdit = null;
      return;
    }
    if (key.name === "enter") {
      const selected = this.selectedBookmark();
      if (selected !== undefined) {
        if (edit.kind === "rename") {
          this.bookmarks = renameBookmark(this.bookmarks, selected.url, edit.value);
          this.message = `Renamed: ${edit.value}`;
        } else {
          this.bookmarks = moveBookmark(this.bookmarks, selected.url, edit.value);
          this.message =
            edit.value.trim().length > 0 ? `Moved to ${edit.value}` : "Removed from folder";
        }
        saveBookmarks(this.bookmarks, this.env, this.home);
      }
      this.bookmarkEdit = null;
      return;
    }
    if (key.name === "backspace") {
      this.bookmarkEdit = { kind: edit.kind, value: edit.value.slice(0, -1) };
      return;
    }
    if (key.name === "char") {
      this.bookmarkEdit = { kind: edit.kind, value: `${edit.value}${key.char}` };
    }
  }

  private handleBookmarksKey(key: Key): void {
    if (this.bookmarkEdit !== null) {
      this.handleBookmarkEditKey(key);
      return;
    }
    if (key.name === "esc") {
      this.modeValue = "normal";
      return;
    }
    if (key.name === "up") {
      this.bookmarkSelected = Math.max(0, this.bookmarkSelected - 1);
      return;
    }
    if (key.name === "down") {
      this.bookmarkSelected += 1;
      this.selectedBookmark();
      return;
    }
    if (key.name === "enter") {
      const selected = this.selectedBookmark();
      if (selected !== undefined) {
        this.modeValue = "normal";
        const tab = this.tab;
        this.enqueueTab(tab, () => this.navigate(tab, selected.url, { push: true }));
      }
      return;
    }
    if (key.name === "delete") {
      const selected = this.selectedBookmark();
      if (selected !== undefined) {
        this.bookmarks = deleteBookmark(this.bookmarks, selected.url);
        saveBookmarks(this.bookmarks, this.env, this.home);
        this.message = `Deleted: ${selected.title || selected.url}`;
      }
      return;
    }
    if (key.name === "backspace") {
      this.bookmarkQuery = this.bookmarkQuery.slice(0, -1);
      this.bookmarkSelected = 0;
      return;
    }
    if (key.name === "char") {
      const char = key.char;
      const selected = this.selectedBookmark();
      if (char === "r" && selected !== undefined) {
        this.bookmarkEdit = { kind: "rename", value: selected.title };
        return;
      }
      if (char === "m" && selected !== undefined) {
        this.bookmarkEdit = { kind: "folder", value: selected.folder ?? "" };
        return;
      }
      if (char === "f") {
        const folders = bookmarkFolders(this.bookmarks);
        if (folders.length === 0) {
          this.bookmarkFolder = null;
        } else if (this.bookmarkFolder === null) {
          this.bookmarkFolder = folders[0] ?? null;
        } else {
          const index = folders.indexOf(this.bookmarkFolder);
          this.bookmarkFolder = index + 1 < folders.length ? (folders[index + 1] ?? null) : null;
        }
        this.bookmarkSelected = 0;
        return;
      }
      if (char === "d" && selected !== undefined) {
        this.bookmarks = deleteBookmark(this.bookmarks, selected.url);
        saveBookmarks(this.bookmarks, this.env, this.home);
        this.message = `Deleted: ${selected.title || selected.url}`;
        return;
      }
      this.bookmarkQuery += char;
      this.bookmarkSelected = 0;
    }
  }

  private openHistoryManager(): void {
    this.selection = null;
    this.message = "";
    this.modeValue = "history";
    this.historyQuery = "";
    this.historySelected = 0;
  }

  private filteredHistoryList(): HistoryEntry[] {
    return filterHistory(this.historyEntries, this.historyQuery).slice().reverse();
  }

  private selectedHistory(): HistoryEntry | undefined {
    const list = this.filteredHistoryList();
    this.historySelected = Math.max(
      0,
      Math.min(this.historySelected, Math.max(0, list.length - 1)),
    );
    return list[this.historySelected];
  }

  private handleHistoryKey(key: Key): void {
    if (key.name === "esc") {
      this.modeValue = "normal";
      return;
    }
    if (key.name === "up") {
      this.historySelected = Math.max(0, this.historySelected - 1);
      return;
    }
    if (key.name === "down") {
      this.historySelected += 1;
      this.selectedHistory();
      return;
    }
    if (key.name === "enter") {
      const selected = this.selectedHistory();
      if (selected !== undefined) {
        this.modeValue = "normal";
        const tab = this.tab;
        this.enqueueTab(tab, () => this.navigate(tab, selected.url, { push: true }));
      }
      return;
    }
    if (key.name === "delete" || (key.name === "char" && key.char === "d")) {
      const selected = this.selectedHistory();
      if (selected !== undefined) {
        this.historyEntries = deleteHistoryEntry(this.historyEntries, selected.url);
        saveHistory(this.historyEntries, this.env, this.home);
        this.message = `Deleted history: ${selected.url}`;
      }
      return;
    }
    if (key.name === "backspace") {
      this.historyQuery = this.historyQuery.slice(0, -1);
      this.historySelected = 0;
      return;
    }
    if (key.name === "char") {
      this.historyQuery += key.char;
      this.historySelected = 0;
    }
  }

  /** Import bookmarks from JSON or Netscape HTML and persist merged entries. */
  importBookmarks(text: string, format: "json" | "html" = "json"): number {
    const incoming = format === "html" ? parseBookmarksHtml(text) : parseBookmarksJson(text);
    this.bookmarks = mergeBookmarks(this.bookmarks, incoming);
    saveBookmarks(this.bookmarks, this.env, this.home);
    return incoming.length;
  }

  /** Export bookmarks as JSON or Netscape HTML. */
  exportBookmarks(format: "json" | "html" = "json"): string {
    return format === "html"
      ? exportBookmarksHtml(this.bookmarks)
      : exportBookmarksJson(this.bookmarks);
  }

  private openFind(): void {
    this.modeValue = "search";
    this.inputValue = "";
    this.tab.search = "";
    this.tab.matches = [];
    this.tab.matchIndex = 0;
  }

  private toggleReaderMode(): void {
    const next = this.settingsValue.readerMode === "reader" ? "full" : "reader";
    this.updateSettings({ readerMode: next });
    const tab = this.tab;
    if (tab.url.length > 0 && !isStartUrl(tab.url)) {
      this.enqueueTab(tab, () => this.navigate(tab, tab.url, { push: false }));
    }
    this.message = `Reader mode: ${next}`;
  }

  private newPrivateTab(): void {
    this.newTab(true);
    this.message = "Private tab — history, cache and session are not saved";
  }

  private toggleReadLater(): void {
    const tab = this.tab;
    if (tab.url.length === 0 || tab.markdown.length === 0) {
      this.message = "Nothing to save for later";
      return;
    }
    const exists = this.readLaterEntries.some((entry) => entry.url === tab.url);
    if (exists) {
      this.readLaterEntries = removeReadLater(this.readLaterEntries, tab.url);
      saveReadLater(this.readLaterEntries, this.env, this.home);
      this.message = `Removed from read later: ${tab.url}`;
      return;
    }
    const entry: ReadLaterEntry = {
      url: tab.url,
      title: tab.title,
      markdown: tab.markdown,
      links: tab.links.map((link) => ({ ...link })),
      images: tab.images.map((image) => ({ ...image })),
      savedAt: this.now(),
    };
    this.readLaterEntries = addReadLater(this.readLaterEntries, entry);
    saveReadLater(this.readLaterEntries, this.env, this.home);
    this.message = `Saved for later: ${tab.url}`;
  }

  private openReadLaterList(): void {
    this.selection = null;
    this.message = "";
    this.modeValue = "readlater";
    this.readLaterSelected = 0;
  }

  private selectedReadLater(): ReadLaterEntry | undefined {
    this.readLaterSelected = Math.max(
      0,
      Math.min(this.readLaterSelected, Math.max(0, this.readLaterEntries.length - 1)),
    );
    return this.readLaterEntries[this.readLaterSelected];
  }

  private openReadLaterEntry(entry: ReadLaterEntry): void {
    const tab = this.tab;
    tab.navigationVersion += 1;
    tab.loading = false;
    tab.loadingUrl = "";
    tab.spinnerIndex = 0;
    if (this.tab === tab) {
      this.selection = null;
    }
    tab.focusedLink = null;
    tab.url = entry.url;
    tab.title = entry.title;
    tab.markdown = entry.markdown;
    tab.imagesSetting = this.settingsValue.images;
    tab.doc = this.buildTabDocument(entry.markdown, entry.images, tab.imagesSetting);
    tab.scroll = 0;
    tab.search = "";
    tab.matches = [];
    tab.matchIndex = 0;
    tab.links = [...entry.links];
    tab.images = [...entry.images];
    tab.feeds = [];
    tab.source = undefined;
    tab.fromCache = false;
    tab.notice = "Offline copy";
    this.focusedBlockIndex = -1;
    if (this.tab === tab) {
      this.message = "Offline copy";
    }
    const snapshot: TabSnapshot = {
      url: tab.url,
      title: tab.title,
      markdown: tab.markdown,
      links: [...tab.links],
      images: [...tab.images],
      scroll: 0,
      source: undefined,
      fromCache: false,
    };
    tab.history = tab.history.slice(0, tab.historyIndex + 1);
    tab.historySnapshots = tab.historySnapshots.slice(0, tab.historyIndex + 1);
    tab.history.push(tab.url);
    tab.historySnapshots.push(snapshot);
    tab.historyIndex = tab.history.length - 1;
    this.persistSession();
  }

  private handleReadLaterKey(key: Key): void {
    if (key.name === "esc") {
      this.modeValue = "normal";
      return;
    }
    if (key.name === "up") {
      this.readLaterSelected = Math.max(0, this.readLaterSelected - 1);
      return;
    }
    if (key.name === "down") {
      this.readLaterSelected += 1;
      this.selectedReadLater();
      return;
    }
    if (key.name === "enter") {
      const entry = this.selectedReadLater();
      if (entry !== undefined) {
        this.modeValue = "normal";
        this.openReadLaterEntry(entry);
      }
      return;
    }
    if (key.name === "delete" || (key.name === "char" && key.char === "d")) {
      const entry = this.selectedReadLater();
      if (entry !== undefined) {
        this.readLaterEntries = removeReadLater(this.readLaterEntries, entry.url);
        saveReadLater(this.readLaterEntries, this.env, this.home);
        this.message = `Removed from read later: ${entry.url}`;
      }
    }
  }

  private docBlocks(): Array<{ kind: "code" | "table"; start: number; end: number; text: string }> {
    const doc = this.tab.doc;
    const blocks: Array<{ kind: "code" | "table"; start: number; end: number; text: string }> = [];
    let index = 0;
    while (index < doc.length) {
      const line = doc[index];
      if (line === undefined) {
        break;
      }
      if (line.style === "code") {
        const start = index;
        while (index < doc.length && doc[index]?.style === "code") {
          index += 1;
        }
        const end = index - 1;
        blocks.push({
          kind: "code",
          start,
          end,
          text: doc
            .slice(start, index)
            .map((item) => item.text)
            .join("\n"),
        });
        continue;
      }
      if (line.text.trim().startsWith("|")) {
        const start = index;
        index += 1;
        while (index < doc.length) {
          const next = doc[index]?.text.trim() ?? "";
          if (next.startsWith("|") || /^-{3,}$/.test(next)) {
            index += 1;
          } else {
            break;
          }
        }
        const end = index - 1;
        blocks.push({
          kind: "table",
          start,
          end,
          text: doc
            .slice(start, index)
            .map((item) => item.text)
            .join("\n"),
        });
        continue;
      }
      index += 1;
    }
    return blocks;
  }

  get focusedBlock(): "code" | "table" | null {
    const block = this.docBlocks()[this.focusedBlockIndex];
    return block?.kind ?? null;
  }

  private focusNextBlock(): void {
    const blocks = this.docBlocks();
    if (blocks.length === 0) {
      this.focusedBlockIndex = -1;
      this.message = "No code block or table on this page";
      return;
    }
    this.focusedBlockIndex = (this.focusedBlockIndex + 1 + blocks.length) % blocks.length;
    const block = blocks[this.focusedBlockIndex];
    if (block !== undefined) {
      this.ensureLineVisible(block.start);
      this.message = `Focused ${block.kind} block ${this.focusedBlockIndex + 1}/${blocks.length}`;
    }
  }

  private copyBlockContent(): void {
    const blocks = this.docBlocks();
    if (blocks.length === 0) {
      this.message = "No code block or table on this page";
      return;
    }
    let block = blocks[this.focusedBlockIndex];
    if (block === undefined) {
      const visibleStart = this.tab.scroll;
      const visibleEnd = this.tab.scroll + this.viewportRows() - 1;
      block = blocks.find(
        (candidate) => candidate.end >= visibleStart && candidate.start <= visibleEnd,
      );
      if (block === undefined) {
        block = blocks[0];
      }
      const index = block === undefined ? -1 : blocks.indexOf(block);
      if (index >= 0) {
        this.focusedBlockIndex = index;
      }
    }
    if (block === undefined) {
      this.message = "No code block or table on this page";
      return;
    }
    this.clipboard(block.text);
    this.message = `Copied ${block.kind} block`;
  }

  private linkPreviewUrl(): string | null {
    const tab = this.tab;
    const index = tab.focusedLink ?? this.hoveredLink;
    if (index === null) {
      return null;
    }
    const link = tab.links.find((candidate) => candidate.index === index);
    return link?.url ?? null;
  }

  private copyLinkUrl(): void {
    const url = this.linkPreviewUrl();
    if (url === null) {
      this.message = "No focused link";
      return;
    }
    this.clipboard(url);
    this.message = `Copied link: ${url}`;
  }

  private async openExternalUrl(): Promise<void> {
    const url = this.linkPreviewUrl() ?? (this.tab.url.length > 0 ? this.tab.url : null);
    if (url === null) {
      this.message = "No URL to open";
      return;
    }
    try {
      await openInBrowser(url, this.opener === undefined ? {} : { opener: this.opener });
      this.message = `Opened in browser: ${url}`;
    } catch (error) {
      this.message = `Open failed: ${error instanceof Error ? error.message : String(error)}`;
    }
  }

  private async openExternalText(mode: "editor" | "pager"): Promise<void> {
    const tab = this.tab;
    if (tab.markdown.length === 0) {
      this.message = "Nothing to open externally";
      return;
    }
    try {
      const command = await openTextExternal(tab.markdown, tab.title, mode, {
        env: this.env,
        ...(this.externalRunner === undefined ? {} : { runner: this.externalRunner }),
      });
      this.message = `Opened in ${mode}: ${command}`;
    } catch (error) {
      this.message = `External ${mode} failed: ${error instanceof Error ? error.message : String(error)}`;
    }
  }

  private runAction(action: KeyAction): void {
    switch (action) {
      case "open":
        this.modeValue = "address";
        this.inputValue = "";
        this.addressSelectAll = false;
        this.suggestionIndex = -1;
        this.refreshSuggestions();
        return;
      case "palette":
        this.openPalette();
        return;
      case "search":
        this.openFind();
        return;
      case "bookmarks":
        this.openBookmarksManager();
        return;
      case "history":
        this.openHistoryManager();
        return;
      case "settings":
        this.openSettings();
        return;
      case "help":
        this.modeValue = "help";
        return;
      case "scrollDown":
        this.scrollBy(1);
        return;
      case "scrollUp":
        this.scrollBy(-1);
        return;
      case "pageDown":
        this.scrollBy(this.viewportRows());
        return;
      case "pageUp":
        this.scrollBy(-this.viewportRows());
        return;
      case "top":
        this.tab.scroll = 0;
        return;
      case "bottom":
        this.tab.scroll = this.maxScroll();
        return;
      case "back": {
        const tab = this.tab;
        this.enqueueTab(tab, () => this.goHistory(tab, -1));
        return;
      }
      case "forward": {
        const tab = this.tab;
        this.enqueueTab(tab, () => this.goHistory(tab, 1));
        return;
      }
      case "reload": {
        const tab = this.tab;
        const url = tab.url;
        if (url.length > 0) {
          this.enqueueTab(tab, () => this.navigate(tab, url, { push: false }));
        }
        return;
      }
      case "bookmark":
        this.toggleBookmarkCurrent();
        return;
      case "export":
        this.exportCurrent();
        return;
      case "newTab":
        this.newTab();
        return;
      case "closeTab":
        this.closeTab();
        return;
      case "nextTab":
        this.switchTab(1);
        return;
      case "prevTab":
        this.switchTab(-1);
        return;
      case "quit":
        this.quitFlag = true;
        return;
      case "readerToggle":
        this.toggleReaderMode();
        return;
      case "copyLink":
        this.copyLinkUrl();
        return;
      case "openExternal":
        void this.openExternalUrl();
        return;
      case "readLater":
        this.toggleReadLater();
        return;
      case "privateTab":
        this.newPrivateTab();
        return;
      case "copyBlock":
        this.copyBlockContent();
        return;
      case "nextMatch":
        this.moveMatch(1);
        return;
      case "prevMatch":
        this.moveMatch(-1);
        return;
      case "nextBlock":
        this.focusNextBlock();
        return;
      case "readLaterList":
        this.openReadLaterList();
        return;
      case "editor":
        void this.openExternalText("editor");
        return;
      case "pager":
        void this.openExternalText("pager");
        return;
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
    const action = actionForKey(key, this.keymap);
    if (action !== null) {
      this.runAction(action);
      return;
    }
    if (name === "char") {
      if (key.char === " ") {
        this.scrollBy(this.viewportRows());
        return;
      }
      if (/^[1-9]$/.test(key.char)) {
        this.followLink(Number(key.char));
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
    if (key.name === "ctrl-k") {
      if (this.modeValue === "palette") {
        this.modeValue = "normal";
      } else {
        this.openPalette();
      }
      return;
    }
    if (key.name === "ctrl-f") {
      this.openFind();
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
    if (this.modeValue === "palette") {
      this.handlePaletteKey(key);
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
    if (this.modeValue === "history") {
      this.handleHistoryKey(key);
      return;
    }
    if (this.modeValue === "readlater") {
      this.handleReadLaterKey(key);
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
    let hoveredLink: number | null = null;
    if (
      (this.modeValue === "normal" || this.modeValue === "address") &&
      row >= CONTENT_ROW &&
      row <= this.height - 3
    ) {
      const hits = this.linkHits.get(row) ?? [];
      const hit = hits.find((candidate) => column >= candidate.start && column < candidate.end);
      if (hit !== undefined && hit.index !== null) {
        hoveredLink = hit.index;
      }
    }
    this.hoveredLink = hoveredLink;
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
    if (mode === "palette" && this.modeValue === "palette") {
      const itemIndex = this.paletteRowItems.get(row);
      const items = this.filteredPaletteItems();
      if (itemIndex !== undefined && items[itemIndex] !== undefined) {
        this.paletteIndex = itemIndex;
        const key: Key = { name: "enter" };
        this.handlePaletteKey(key);
      } else if (row >= CONTENT_ROW) {
        this.modeValue = "normal";
      }
      return;
    }
    if (mode === "bookmarks" && this.modeValue === "bookmarks") {
      const index = this.bookmarkRowActions.get(row);
      if (index !== undefined) {
        this.bookmarkSelected = index;
        this.handleBookmarksKey({ name: "enter" });
      }
      return;
    }
    if (mode === "readlater" && this.modeValue === "readlater") {
      const index = this.readLaterRowActions.get(row);
      if (index !== undefined) {
        this.readLaterSelected = index;
        this.handleReadLaterKey({ name: "enter" });
      }
      return;
    }
    if (mode === "history" && this.modeValue === "history") {
      const index = this.historyRowActions.get(row);
      if (index !== undefined) {
        this.historySelected = index;
        this.handleHistoryKey({ name: "enter" });
      }
      return;
    }
    if (mode === "address" && this.modeValue === "address" && row >= CONTENT_ROW) {
      const index = this.suggestionRowActions.get(row);
      if (index !== undefined) {
        const chosen = this.suggestions[index];
        if (chosen !== undefined) {
          this.suggestionIndex = index;
          this.handleAddressKey({ name: "enter" });
        }
      }
      return;
    }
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
  private async fetchImageAsset(url: string, config: ScrynetConfig = this.config): Promise<void> {
    try {
      const bytes = await this.fetchImageImpl(url, config);
      if (this.imageTimedOut.has(url)) {
        return;
      }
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
      if (!this.imageTimedOut.has(url)) {
        this.imageBoxes.set(url, { cols: 0, rows: 0 });
        this.imageEscapes.set(url, null);
      }
    } finally {
      this.imageTried.add(url);
    }
  }

  private loadImageAsset(url: string, config: ScrynetConfig = this.config): Promise<void> {
    if (this.imageTried.has(url)) {
      return Promise.resolve();
    }
    const existing = this.imageFetches.get(url);
    if (existing !== undefined) {
      return existing;
    }
    const task = this.fetchImageAsset(url, config);
    this.imageFetches.set(url, task);
    void task.finally(() => {
      if (this.imageFetches.get(url) === task) {
        this.imageFetches.delete(url);
      }
    });
    return task;
  }

  private ensureKittyUpload(url: string): void {
    if (
      this.protocolValue !== "kitty" ||
      this.kittyUploadQueued.has(url) ||
      this.imageTimedOut.has(url)
    ) {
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

  private markImageTimedOut(url: string): void {
    if (this.imageTimedOut.has(url)) {
      return;
    }
    this.imageTimedOut.add(url);
    this.imageTried.add(url);
    this.imageBoxes.set(url, { cols: 0, rows: IMAGE_ROWS });
    this.imageEscapes.set(url, null);
  }

  private async prefetchPageImages(
    tab: Tab,
    requestVersion: number,
    markdown: string,
    requestConfig: ScrynetConfig = this.config,
  ): Promise<void> {
    const allUrls = referencedImageUrls(markdown);
    const urls = allUrls
      .filter((url) => {
        if (!this.imageTried.has(url)) {
          return true;
        }
        if (this.protocolValue !== "kitty") {
          return false;
        }
        const payload = this.kittyPayloads.get(url);
        return typeof payload === "string" && !this.kittyUploadQueued.has(url);
      })
      .slice(0, Math.max(1, requestConfig.fetch.imagePrefetchMaxImages));
    if (urls.length === 0) {
      return;
    }
    const deadline = Date.now() + Math.max(1, requestConfig.fetch.imagePrefetchTimeoutMs);
    const delay = (ms: number) =>
      new Promise<void>((resolve) => {
        setTimeout(resolve, Math.max(0, ms));
      });
    const concurrency = Math.min(
      Math.max(1, requestConfig.fetch.imagePrefetchConcurrency),
      urls.length,
    );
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
        const remaining = deadline - Date.now();
        if (remaining <= 0) {
          this.markImageTimedOut(url);
          continue;
        }
        await Promise.race([this.loadImageAsset(url, requestConfig), delay(remaining)]);
        if (tab.closed || tab.navigationVersion !== requestVersion) {
          return;
        }
        if (this.imageTimedOut.has(url)) {
          continue;
        }
        if (Date.now() >= deadline) {
          this.markImageTimedOut(url);
          continue;
        }
        if (this.protocolValue === "kitty") {
          this.ensureKittyUpload(url);
        }
      }
    };
    await Promise.all(Array.from({ length: concurrency }, () => worker()));
    if (tab.closed || tab.navigationVersion !== requestVersion) {
      return;
    }
    for (const url of urls) {
      if (!this.imageTried.has(url) && !this.imageBoxes.has(url)) {
        this.markImageTimedOut(url);
      }
    }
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
    const preview = this.linkPreviewUrl();
    if (preview !== null) {
      parts.push(`link ${preview}`);
    }
    if (this.settingsValue.screenReader && tab.doc.length > 0) {
      parts.push(`line ${tab.scroll + 1}/${tab.doc.length}`);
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
    if (tab.private) {
      parts.push("private");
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
        return [
          "Enter go · Tab accept suggestion · ↑↓ select · Esc cancel",
          "Enter · Tab · ↑↓ · Esc",
        ];
      case "search":
        return ["Live search · Enter confirm · Esc clear · n/N next/prev", "Enter · Esc · n/N"];
      case "palette":
        return ["Type to filter · ↑↓ select · Enter run · Esc close", "↑↓ · Enter · Esc"];
      case "bookmarks":
        return [
          "Type filter · ↑↓ select · Enter open · r rename · m folder · f filter folder · d delete · Esc close",
          "↑↓ · Enter · r/m/f/d · Esc",
        ];
      case "history":
        return [
          "Type filter · ↑↓ select · Enter open · d delete · Esc close",
          "↑↓ · Enter · d · Esc",
        ];
      case "readlater":
        return ["↑↓ select · Enter open offline · d delete · Esc close", "↑↓ · Enter · d · Esc"];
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
    const budget = Math.max(1, this.width - stringWidth(meta) - 1);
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
      const counter =
        this.tab.matches.length > 0
          ? ` (${this.tab.matchIndex + 1}/${this.tab.matches.length})`
          : "";
      const promptPlain = `/${stripControlChars(this.inputValue)}█${counter}`;
      const prompt = theme.colored ? paintRole(theme, "brand", promptPlain) : promptPlain;
      const hintBudget = Math.max(1, budget - stringWidth(promptPlain) - 3);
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
    const gap = Math.max(1, this.width - stringWidth(leftPlain) - stringWidth(meta));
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
    this.pendingConfirmAction = null;
    this.modeValue = "settings";
    this.settingsEditing = false;
    this.settingsEditValue = "";
    this.settingsSelected = 0;
    this.settingsScroll = 0;
    this.settingsRowActions.clear();
  }

  private closeSettings(): void {
    this.settingsEditing = false;
    this.pendingConfirmAction = null;
    if (this.modeValue === "settings") {
      this.modeValue = "normal";
    }
  }

  private updateSettings(patch: Partial<SettingsState>, persist = true): void {
    const previous = this.settingsValue;
    const normalized = normalizeSettings({ ...previous, ...patch });
    this.settingsValue = normalized;
    this.keymap = resolveKeymap(normalized.keymap);
    this.config = effectiveConfig(this.baseConfig, normalized);
    if (persist) {
      saveSettings(normalized, this.env, this.home);
    }
    if (previous.images !== normalized.images) {
      for (const tab of this.tabList) {
        tab.imagesSetting = effectiveConfig(this.baseConfig, normalized, tab.url).images;
      }
    }
    if (
      previous.lineWidth !== normalized.lineWidth ||
      previous.images !== normalized.images ||
      previous.screenReader !== normalized.screenReader
    ) {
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
    this.keymap = resolveKeymap(this.settingsValue.keymap);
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
    if (id === "readerMode") {
      const next = cycleChoice(READER_MODE_CHOICES, this.settingsValue.readerMode, delta);
      this.updateSettings({ readerMode: next });
      return;
    }
    if (id === "keymap") {
      if (direction === 0) {
        this.settingsEditing = true;
        this.settingsEditValue = JSON.stringify(this.settingsValue.keymap);
      }
      return;
    }
    if (id === "siteOverrides") {
      if (direction === 0) {
        this.settingsEditing = true;
        this.settingsEditValue = JSON.stringify(this.settingsValue.siteOverrides);
      }
      return;
    }
    if (id === "clearCacheOnExit") {
      this.updateSettings({ clearCacheOnExit: !this.settingsValue.clearCacheOnExit });
      return;
    }
    if (id === "clearHistoryOnExit") {
      this.updateSettings({ clearHistoryOnExit: !this.settingsValue.clearHistoryOnExit });
      return;
    }
    if (id === "clearSessionOnExit") {
      this.updateSettings({ clearSessionOnExit: !this.settingsValue.clearSessionOnExit });
      return;
    }
    if (id === "screenReader") {
      this.updateSettings({ screenReader: !this.settingsValue.screenReader });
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
    const destructive = new Set<SettingId>([
      "clearCache",
      "clearHistory",
      "clearBookmarks",
      "clearSession",
      "resetSettings",
    ]);
    if (direction === 0 && destructive.has(id)) {
      if (this.pendingConfirmAction !== id) {
        this.pendingConfirmAction = id;
        this.message = `Press Enter/Space again to confirm ${id.replace(/^clear/, "clear ")}`;
        return;
      }
      this.pendingConfirmAction = null;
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
      const row = this.currentSettingRow();
      this.settingsEditing = false;
      if (row?.id === "keymap") {
        try {
          const parsed: unknown = JSON.parse(this.settingsEditValue.trim() || "{}");
          const keymap = validateKeymap(parsed);
          this.updateSettings({ keymap });
          this.message = "Keymap updated";
        } catch (error) {
          this.message = `Invalid keymap: ${error instanceof Error ? error.message : String(error)}`;
        }
        return;
      }
      if (row?.id === "siteOverrides") {
        try {
          const parsed: unknown = JSON.parse(this.settingsEditValue.trim() || "{}");
          const siteOverrides = validateSiteOverrides(parsed);
          this.updateSettings({ siteOverrides });
          this.message = "Site overrides updated";
        } catch (error) {
          this.message = `Invalid site overrides: ${error instanceof Error ? error.message : String(error)}`;
        }
        return;
      }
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
      this.pendingConfirmAction = null;
      this.settingsSelected = Math.max(0, this.settingsSelected - 1);
      return;
    }
    if (key.name === "down" || (key.name === "char" && key.char === "j")) {
      this.pendingConfirmAction = null;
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
    if (this.modeValue === "palette") {
      const items = this.filteredPaletteItems();
      this.paletteIndex = Math.max(0, Math.min(this.paletteIndex, Math.max(0, items.length - 1)));
      this.paletteRowItems.clear();
      if (items.length === 0) {
        return [
          {
            text: lineIndent(
              indent,
              theme.colored
                ? paintRole(theme, "secondary", "No matching commands")
                : "No matching commands",
            ),
            image: null,
          },
          ...Array.from({ length: Math.max(0, viewport - 1) }, () => ({
            text: "",
            image: null,
          })),
        ];
      }
      return Array.from({ length: viewport }, (_, line) => {
        const item = items[line];
        if (item === undefined) {
          return { text: "", image: null };
        }
        const selected = line === this.paletteIndex;
        const plain = truncate(
          `${selected ? ">" : " "} ${item.label}${item.hint.length > 0 ? ` — ${item.hint}` : ""}`,
          this.contentWidth(),
        );
        const styled = selected
          ? `\x1b[1;7m${paintRole(theme, "focus", plain)}\x1b[0m`
          : theme.colored
            ? paintRole(theme, "foreground", plain)
            : plain;
        this.paletteRowItems.set(CONTENT_ROW + line, line);
        return { text: lineIndent(indent, styled), image: null };
      });
    }
    if (this.modeValue === "bookmarks") {
      const list = this.filteredBookmarksList();
      this.bookmarkSelected = Math.max(
        0,
        Math.min(this.bookmarkSelected, Math.max(0, list.length - 1)),
      );
      this.bookmarkRowActions.clear();
      const lines: Array<{ readonly text: string; readonly action?: number }> = [
        { text: "Bookmarks (esc to close)" },
      ];
      if (this.bookmarkEdit !== null) {
        const label = this.bookmarkEdit.kind === "rename" ? "Rename" : "Folder";
        lines.push({ text: `${label}: ${this.bookmarkEdit.value}█ — Enter save · Esc cancel` });
      } else if (this.bookmarkQuery.length > 0 || this.bookmarkFolder !== null) {
        lines.push({
          text: `Filter: ${this.bookmarkQuery}${this.bookmarkFolder !== null ? ` · folder ${this.bookmarkFolder}` : ""}`,
        });
      }
      lines.push({ text: "" });
      list.forEach((bookmark, index) => {
        const folder = bookmark.folder === undefined ? "" : ` [${bookmark.folder}]`;
        lines.push({
          text: `${index + 1}. ${stripControlChars(bookmark.title)} — ${stripControlChars(bookmark.url)}${folder}`,
          action: index,
        });
      });
      if (list.length === 0) {
        lines.push({ text: "No bookmarks match" });
      }
      return lines.slice(0, viewport).map((line, index) => {
        const selected = line.action !== undefined && line.action === this.bookmarkSelected;
        const plain = line.text;
        let styled: string;
        if (selected) {
          styled = `\x1b[1;7m${paintRole(theme, "focus", plain)}\x1b[0m`;
        } else if (index === 0) {
          styled = theme.colored ? paintRole(theme, "brand", plain) : plain;
        } else if (theme.colored) {
          styled = paintRole(theme, "foreground", plain);
        } else {
          styled = plain;
        }
        if (line.action !== undefined) {
          this.bookmarkRowActions.set(CONTENT_ROW + index, line.action);
        }
        return { text: lineIndent(indent, styled), image: null };
      });
    }
    if (this.modeValue === "history") {
      const list = this.filteredHistoryList();
      this.historySelected = Math.max(
        0,
        Math.min(this.historySelected, Math.max(0, list.length - 1)),
      );
      this.historyRowActions.clear();
      const lines: Array<{ readonly text: string; readonly action?: number }> = [
        { text: "History (esc to close)" },
      ];
      if (this.historyQuery.length > 0) {
        lines.push({ text: `Filter: ${this.historyQuery}` });
      }
      lines.push({ text: "" });
      list.forEach((entry, index) => {
        lines.push({
          text: `${index + 1}. ${stripControlChars(entry.title)} — ${stripControlChars(entry.url)}`,
          action: index,
        });
      });
      if (list.length === 0) {
        lines.push({ text: "No history entries match" });
      }
      return lines.slice(0, viewport).map((line, index) => {
        const selected = line.action !== undefined && line.action === this.historySelected;
        const plain = line.text;
        let styled: string;
        if (selected) {
          styled = `\x1b[1;7m${paintRole(theme, "focus", plain)}\x1b[0m`;
        } else if (index === 0) {
          styled = theme.colored ? paintRole(theme, "brand", plain) : plain;
        } else if (theme.colored) {
          styled = paintRole(theme, "foreground", plain);
        } else {
          styled = plain;
        }
        if (line.action !== undefined) {
          this.historyRowActions.set(CONTENT_ROW + index, line.action);
        }
        return { text: lineIndent(indent, styled), image: null };
      });
    }
    if (this.modeValue === "readlater") {
      this.readLaterSelected = Math.max(
        0,
        Math.min(this.readLaterSelected, Math.max(0, this.readLaterEntries.length - 1)),
      );
      this.readLaterRowActions.clear();
      const lines: Array<{ readonly text: string; readonly action?: number }> = [
        { text: "Read later (esc to close)" },
        { text: "" },
      ];
      this.readLaterEntries.forEach((entry, index) => {
        lines.push({
          text: `${index + 1}. ${stripControlChars(entry.title)} — ${stripControlChars(entry.url)}`,
          action: index,
        });
      });
      if (this.readLaterEntries.length === 0) {
        lines.push({ text: "No saved pages" });
      }
      return lines.slice(0, viewport).map((line, index) => {
        const selected = line.action !== undefined && line.action === this.readLaterSelected;
        const plain = line.text;
        let styled: string;
        if (selected) {
          styled = `\x1b[1;7m${paintRole(theme, "focus", plain)}\x1b[0m`;
        } else if (index === 0) {
          styled = theme.colored ? paintRole(theme, "brand", plain) : plain;
        } else if (theme.colored) {
          styled = paintRole(theme, "foreground", plain);
        } else {
          styled = plain;
        }
        if (line.action !== undefined) {
          this.readLaterRowActions.set(CONTENT_ROW + index, line.action);
        }
        return { text: lineIndent(indent, styled), image: null };
      });
    }
    if (this.modeValue === "address" && this.suggestions.length > 0) {
      this.suggestionRowActions.clear();
      return Array.from({ length: viewport }, (_, line) => {
        const suggestion = this.suggestions[line];
        if (suggestion === undefined) {
          return { text: "", image: null };
        }
        const selected = line === this.suggestionIndex;
        const marker = suggestion.kind === "bookmark" ? "★" : "↺";
        const plain = truncate(
          `${selected ? ">" : " "} ${marker} ${suggestion.title || suggestion.url} — ${suggestion.url}`,
          this.contentWidth(),
        );
        const styled = selected
          ? `\x1b[1;7m${paintRole(theme, "focus", plain)}\x1b[0m`
          : theme.colored
            ? paintRole(theme, "foreground", plain)
            : plain;
        this.suggestionRowActions.set(CONTENT_ROW + line, line);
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
    const blocks = this.docBlocks();
    const focusedBlock = blocks[this.focusedBlockIndex];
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
      const blockFocused =
        focusedBlock !== undefined &&
        docIndex >= focusedBlock.start &&
        docIndex <= focusedBlock.end;
      const styledText = blockFocused ? `\x1b[7m${styled.text}\x1b[27m` : styled.text;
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
        if (!focusedImage && tab.imagesSetting !== "off") {
          rowImage = this.imageEscapes.get(line.image.url) ?? null;
        }
      }
      rows.push({
        text: lineIndent(indent, styledText),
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
