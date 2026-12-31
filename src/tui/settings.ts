import type {
  CacheTtlPreset,
  ImageSetting,
  LineWidthSetting,
  RateLimitPreset,
  ReaderModeSetting,
  SearchEngineSetting,
  SettingsState,
  TimeoutPreset,
} from "../state/state.js";
import {
  CACHE_TTL_CHOICES,
  IMAGE_CHOICES,
  LINE_WIDTH_CHOICES,
  RATE_LIMIT_CHOICES,
  READER_MODE_CHOICES,
  SEARCH_ENGINE_CHOICES,
  TIMEOUT_CHOICES,
} from "../state/state.js";
import { paintRole, THEME_NAMES, type Theme, type ThemeName } from "../theme.js";
import type { ScreenRow } from "./screen.js";
import { lineIndent, truncate } from "./text.js";

export type SettingId =
  | "theme"
  | "lineWidth"
  | "reducedMotion"
  | "images"
  | "restoreSession"
  | "startPage"
  | "searchEngine"
  | "readerMode"
  | "keymap"
  | "siteOverrides"
  | "clearCacheOnExit"
  | "clearHistoryOnExit"
  | "clearSessionOnExit"
  | "screenReader"
  | "headless"
  | "mirror"
  | "timeoutPreset"
  | "rateLimitPreset"
  | "cacheTtlPreset"
  | "clearCache"
  | "clearHistory"
  | "clearBookmarks"
  | "clearSession"
  | "resetSettings";

export interface SettingRow {
  readonly section: string;
  readonly id: SettingId;
  readonly label: string;
  readonly value: string;
  readonly description: string;
  readonly kind: "cycle" | "toggle" | "text" | "action";
  readonly choices?: readonly (string | number)[];
}

export interface SettingEntry {
  readonly section?: string;
  readonly row?: SettingRow;
}

export function cycleChoice<T extends string | number>(
  choices: readonly T[],
  current: T,
  direction: number,
): T {
  const index = choices.indexOf(current);
  const delta = direction === 0 ? 1 : direction;
  return choices[(index + delta + choices.length) % choices.length] ?? current;
}

export function themeChoices(): readonly ThemeName[] {
  return THEME_NAMES;
}

export function settingsRows(
  settings: SettingsState,
  activeTheme: ThemeName,
): readonly SettingRow[] {
  const s = settings;
  const forced = activeTheme === "mono" && s.theme !== "mono";
  const onOff = (value: boolean): string => (value ? "on" : "off");
  const rows: SettingRow[] = [
    row(
      "Appearance",
      "theme",
      "Theme",
      forced ? `${activeTheme} (forced from ${s.theme})` : s.theme,
      "1. mono / 2. ansi / 3. brand · monochrome",
      "cycle",
      THEME_NAMES,
    ),
    row(
      "Appearance",
      "lineWidth",
      "Line width",
      String(s.lineWidth),
      "60 / 72 / 88 / 120 / full columns",
      "cycle",
      LINE_WIDTH_CHOICES,
    ),
    row(
      "Appearance",
      "reducedMotion",
      "Reduced motion",
      onOff(s.reducedMotion),
      "stop marquee, spinner and splash animation",
      "toggle",
    ),
    row(
      "Content",
      "images",
      "Images",
      s.images,
      "auto load or off placeholders without fetch",
      "cycle",
      IMAGE_CHOICES,
    ),
    row(
      "Content",
      "restoreSession",
      "Restore session",
      onOff(s.restoreSession),
      "restore saved tabs on startup",
      "toggle",
    ),
    row(
      "Content",
      "startPage",
      "Start page",
      s.startPage === "blank" ? "blank" : s.startPage,
      "blank or URL opened on start/new tab",
      "text",
    ),
    row(
      "Content",
      "searchEngine",
      "Search engine",
      s.searchEngine,
      "duckduckgo / google / none for non-URL input",
      "cycle",
      SEARCH_ENGINE_CHOICES,
    ),
    row("Network", "headless", "Headless", onOff(s.headless), "system Chrome fallback", "toggle"),
    row("Network", "mirror", "Reader mirror", onOff(s.mirror), "reader mirror fallback", "toggle"),
    row(
      "Network",
      "timeoutPreset",
      "Timeout",
      s.timeoutPreset,
      "5s / 10s / 15s / 30s",
      "cycle",
      TIMEOUT_CHOICES,
    ),
    row(
      "Network",
      "rateLimitPreset",
      "Rate limit",
      s.rateLimitPreset,
      "off / 250ms / 500ms / 1s",
      "cycle",
      RATE_LIMIT_CHOICES,
    ),
    row(
      "Network",
      "cacheTtlPreset",
      "Cache TTL",
      s.cacheTtlPreset,
      "off / 15m / 1h / 24h",
      "cycle",
      CACHE_TTL_CHOICES,
    ),
    row("Data", "clearCache", "Clear cache", "", "remove cached pages", "action"),
    row("Data", "clearHistory", "Clear history", "", "remove visited history", "action"),
    row("Data", "clearBookmarks", "Clear bookmarks", "", "remove saved bookmarks", "action"),
    row("Data", "clearSession", "Clear session", "", "remove saved tabs and reset tabs", "action"),
    row(
      "Data",
      "resetSettings",
      "Reset settings",
      "",
      "remove settings file and restore defaults",
      "action",
    ),
    row(
      "Reading",
      "readerMode",
      "Reader mode",
      s.readerMode,
      "reader (Readability) or full (pruned main container)",
      "cycle",
      READER_MODE_CHOICES,
    ),
    row(
      "Reading",
      "keymap",
      "Keymap overrides",
      Object.keys(s.keymap).length === 0 ? "defaults" : JSON.stringify(s.keymap),
      "JSON action-to-key overrides (Enter to edit)",
      "text",
    ),
    row(
      "Reading",
      "screenReader",
      "Screen reader line mode",
      onOff(s.screenReader),
      "show one document line at a time with line counter",
      "toggle",
    ),
    row(
      "Privacy",
      "siteOverrides",
      "Site overrides",
      Object.keys(s.siteOverrides).length === 0 ? "none" : JSON.stringify(s.siteOverrides),
      "JSON hostname -> {headless,mirror,images,trackerStripping} (Enter to edit)",
      "text",
    ),
    row(
      "Privacy",
      "clearCacheOnExit",
      "Clear cache on exit",
      onOff(s.clearCacheOnExit),
      "remove cached pages when scrynet exits",
      "toggle",
    ),
    row(
      "Privacy",
      "clearHistoryOnExit",
      "Clear history on exit",
      onOff(s.clearHistoryOnExit),
      "remove history when scrynet exits",
      "toggle",
    ),
    row(
      "Privacy",
      "clearSessionOnExit",
      "Clear session on exit",
      onOff(s.clearSessionOnExit),
      "remove saved session when scrynet exits",
      "toggle",
    ),
  ];
  return rows;
}

function row(
  section: string,
  id: SettingId,
  label: string,
  value: string,
  description: string,
  kind: SettingRow["kind"],
  choices?: readonly (string | number)[],
): SettingRow {
  return {
    section,
    id,
    label,
    value,
    description,
    kind,
    ...(choices === undefined ? {} : { choices }),
  };
}

export function settingsEntries(rows: readonly SettingRow[]): readonly SettingEntry[] {
  const entries: SettingEntry[] = [];
  let current = "";
  for (const setting of rows) {
    if (setting.section !== current) {
      entries.push({ section: setting.section });
      current = setting.section;
    }
    entries.push({ row: setting });
  }
  return entries;
}

export function formatSettingRow(setting: SettingRow, editing: boolean, editValue: string): string {
  if (setting.kind === "action") {
    return `${setting.label} — ${setting.description}`;
  }
  if (
    (setting.id === "startPage" || setting.id === "keymap" || setting.id === "siteOverrides") &&
    editing
  ) {
    return `${setting.label}: ${editValue}█ — Enter save · Esc cancel`;
  }
  return `${setting.label}: ${setting.value} — ${setting.description}`;
}

export type {
  CacheTtlPreset,
  ImageSetting,
  LineWidthSetting,
  RateLimitPreset,
  ReaderModeSetting,
  SearchEngineSetting,
  TimeoutPreset,
};

export interface SettingsRenderResult {
  readonly rows: ScreenRow[];
  readonly selected: number;
  readonly scroll: number;
  readonly actions: Map<number, SettingId>;
}

export function renderSettingsRows(params: {
  readonly viewport: number;
  readonly contentWidth: number;
  readonly firstRow: number;
  readonly indent: string;
  readonly theme: Theme;
  readonly settings: SettingsState;
  readonly selected: number;
  readonly scroll: number;
  readonly editing: boolean;
  readonly editValue: string;
}): SettingsRenderResult {
  const rows = settingsRows(params.settings, params.theme.name);
  const entries = settingsEntries(rows);
  const actions = new Map<number, SettingId>();
  if (rows.length === 0) {
    return { rows: [], selected: 0, scroll: 0, actions };
  }
  const selected = Math.max(0, Math.min(params.selected, rows.length - 1));
  const selectedId = rows[selected]?.id;
  const selectedLine = entries.findIndex((entry) => entry.row?.id === selectedId);
  let scroll = params.scroll;
  const maxScroll = Math.max(0, entries.length - params.viewport);
  if (selectedLine >= 0) {
    if (selectedLine < scroll) {
      scroll = selectedLine;
    } else if (selectedLine >= scroll + params.viewport) {
      scroll = selectedLine - params.viewport + 1;
    }
  }
  scroll = Math.max(0, Math.min(scroll, maxScroll));
  const result: ScreenRow[] = [];
  for (let line = 0; line < params.viewport; line += 1) {
    const entry = entries[scroll + line];
    if (entry === undefined) {
      result.push({ text: "", image: null });
      continue;
    }
    if (entry.section !== undefined) {
      const text = truncate(` ${entry.section}`, params.contentWidth);
      const styled = params.theme.colored
        ? `\x1b[1m${paintRole(params.theme, "brand", text)}\x1b[22m`
        : `\x1b[1m${text}\x1b[22m`;
      result.push({ text: lineIndent(params.indent, styled), image: null });
      continue;
    }
    const row = entry.row;
    if (row === undefined) {
      result.push({ text: "", image: null });
      continue;
    }
    const isSelected = row.id === selectedId;
    const plain = truncate(
      `${isSelected ? ">" : " "} ${formatSettingRow(row, params.editing, params.editValue)}`,
      params.contentWidth,
    );
    let styled: string;
    if (isSelected) {
      styled = `\x1b[1;7m${paintRole(params.theme, "focus", plain)}\x1b[0m`;
    } else if (params.theme.colored) {
      styled = paintRole(params.theme, row.kind === "action" ? "warning" : "foreground", plain);
    } else {
      styled = plain;
    }
    const surface =
      params.theme.roles.surfaceRaised.open.length > 0 && !isSelected
        ? paintRole(
            params.theme,
            "surfaceRaised",
            `${styled}${" ".repeat(Math.max(0, params.contentWidth - plain.length))}`,
          )
        : styled;
    result.push({ text: lineIndent(params.indent, surface), image: null });
    actions.set(params.firstRow + line, row.id);
  }
  return { rows: result, selected, scroll, actions };
}
