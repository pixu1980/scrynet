import { padEndWidth, sliceByWidthWindow, stringWidth } from "../render/width.js";
import { stripControlChars } from "../sanitize.js";
import { MONO_THEME, paintRole, type Theme } from "../theme.js";
import { ansiTruncate, truncate } from "./text.js";

export interface TabBarTab {
  readonly title: string;
  readonly url: string;
  readonly loading?: boolean;
  readonly spinnerIndex?: number;
}

const TAB_SPINNERS = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"] as const;

export interface TabCell {
  readonly start: number;
  readonly end: number;
  readonly index: number;
}

export interface PlusCell {
  readonly start: number;
  readonly end: number;
}

export interface TabBarHover {
  readonly index: number | null;
  readonly close: boolean;
  readonly plus: boolean;
}

const TAB_PAD_LEFT = 2;
const TAB_PAD_RIGHT = 3;
const TAB_MAX_WIDTH = 28;
const MARQUEE_STEP_MS = 320;
const PLUS_WIDTH = 5;

export class TabBar {
  cells: TabCell[] = [];
  plusCell: PlusCell | null = null;
  private marqueeLabel = "";
  private marqueeInner = 0;
  private marqueeOffset = 0;
  private marqueeAccumulator = 0;
  private marqueeKey = "";

  reset(): void {
    this.marqueeOffset = 0;
    this.marqueeAccumulator = 0;
  }

  private marqueeWindow(): string {
    const cycle = `${this.marqueeLabel}${" ".repeat(3)}`;
    const cycleWidth = stringWidth(cycle);
    if (cycleWidth === 0 || this.marqueeInner <= 0) {
      return "";
    }
    const start = this.marqueeOffset % cycleWidth;
    return sliceByWidthWindow(`${cycle}${cycle}`, start, this.marqueeInner);
  }

  private rawFor(tab: TabBarTab | undefined, index: number): string {
    if (tab === undefined) {
      return "";
    }
    const title = stripControlChars(tab.title);
    const url = stripControlChars(tab.url);
    const label = title.length > 0 ? title : url.length > 0 ? url : "New tab";
    if (tab.loading === true) {
      const glyph = TAB_SPINNERS[(tab.spinnerIndex ?? 0) % TAB_SPINNERS.length] ?? "⠋";
      return `${glyph} ${index + 1}: ${label}`;
    }
    return `${index + 1}: ${label}`;
  }

  private activeRaw(tabs: readonly TabBarTab[], activeIndex: number): string {
    return this.rawFor(tabs[activeIndex], activeIndex);
  }

  private syncMarquee(
    tabs: readonly TabBarTab[],
    activeIndex: number,
  ): { label: string; overflow: boolean } {
    const raw = this.activeRaw(tabs, activeIndex);
    if (raw.length === 0) {
      return { label: "", overflow: false };
    }
    const key = `${activeIndex}:${raw}:${this.marqueeInner}`;
    if (this.marqueeLabel !== raw || this.marqueeKey !== key) {
      this.marqueeLabel = raw;
      this.marqueeKey = key;
      this.marqueeOffset = 0;
      this.marqueeAccumulator = 0;
    }
    const overflow = this.marqueeInner > 0 && stringWidth(raw) > this.marqueeInner;
    if (!overflow) {
      this.marqueeOffset = 0;
      this.marqueeAccumulator = 0;
    }
    return { label: raw, overflow };
  }

  advanceMarquee(tabs: readonly TabBarTab[], activeIndex: number): boolean {
    const { label, overflow } = this.syncMarquee(tabs, activeIndex);
    if (!overflow) {
      return false;
    }
    this.marqueeOffset = (this.marqueeOffset + 1) % (stringWidth(label) + 3);
    return true;
  }

  tickMarquee(tabs: readonly TabBarTab[], activeIndex: number, elapsedMs: number): boolean {
    const { label, overflow } = this.syncMarquee(tabs, activeIndex);
    if (!overflow) {
      return false;
    }
    this.marqueeAccumulator += elapsedMs;
    let moved = false;
    while (this.marqueeAccumulator >= MARQUEE_STEP_MS) {
      this.marqueeAccumulator -= MARQUEE_STEP_MS;
      this.marqueeOffset = (this.marqueeOffset + 1) % (stringWidth(label) + 3);
      moved = true;
    }
    return moved;
  }

  render(
    tabs: readonly TabBarTab[],
    activeIndex: number,
    width: number,
    hover: TabBarHover,
    theme: Theme = MONO_THEME,
  ): string {
    const count = tabs.length;
    this.cells = [];
    this.plusCell = null;
    if (count === 0) {
      return "";
    }
    const separator = 1;
    const tabsArea = Math.max(6, width - PLUS_WIDTH - 1);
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
        Math.min(activeIndex - Math.floor(visibleCount / 2), count - visibleCount),
      );
    }
    const parts: string[] = [];
    const separatorCell = theme.colored ? paintRole(theme, "border", "│") : "\x1b[2m│\x1b[22m";
    const focusOpen = theme.roles.focus.open;
    const focusClose = theme.roles.focus.close;
    let col = 0;
    for (let i = first; i < Math.min(count, first + visibleCount); i += 1) {
      const tab = tabs[i];
      if (tab === undefined) {
        continue;
      }
      if (col > 0) {
        parts.push(separatorCell);
        col += 1;
      }
      const raw = this.rawFor(tab, i);
      const active = i === activeIndex;
      if (active) {
        this.marqueeLabel = raw;
        this.marqueeInner = inner;
      }
      const content = active
        ? stringWidth(raw) <= inner
          ? padEndWidth(raw, inner)
          : padEndWidth(this.marqueeWindow(), inner)
        : padEndWidth(truncate(raw, inner), inner);
      const hovered = i === hover.index;
      let glyphStyle: string;
      if (hover.close) {
        glyphStyle = theme.colored
          ? `${focusOpen}\x1b[1;4m×\x1b[24;22m${focusClose}`
          : "\x1b[1;4m×\x1b[24;22m";
      } else {
        glyphStyle = "\x1b[1m×\x1b[22m";
      }
      const restoreOuter = active
        ? ""
        : theme.colored
          ? `\x1b[2m${theme.roles.secondary.open}`
          : "\x1b[2m";
      const closeGlyph = hovered ? ` ${glyphStyle}${restoreOuter} ` : " ".repeat(TAB_PAD_RIGHT);
      const padded = `${" ".repeat(TAB_PAD_LEFT)}${content}${closeGlyph}`;
      this.cells.push({ start: col, end: col + cellWidth, index: i });
      if (!theme.colored) {
        parts.push(active ? `\x1b[7m${padded}\x1b[27m` : `\x1b[2m${padded}\x1b[22m`);
      } else if (active) {
        const selectedOpen = theme.roles.selected.open;
        if (selectedOpen.length > 0) {
          parts.push(
            `${selectedOpen}${theme.roles.brand.open}\x1b[1m${padded}${theme.roles.brand.close}\x1b[0m`,
          );
        } else {
          parts.push(
            `\x1b[1;7m${theme.roles.brand.open}${padded}${theme.roles.brand.close}\x1b[0m`,
          );
        }
      } else {
        parts.push(
          `\x1b[2m${theme.roles.secondary.open}${padded}${theme.roles.secondary.close}\x1b[22m`,
        );
      }
      col += cellWidth;
    }
    if (col + separator + PLUS_WIDTH <= width) {
      parts.push(separatorCell);
      col += separator;
      this.plusCell = { start: col, end: col + PLUS_WIDTH };
      const plusBody = "  +  ";
      if (!theme.colored) {
        parts.push(hover.plus ? `\x1b[7m${plusBody}\x1b[27m` : `\x1b[2m${plusBody}\x1b[22m`);
      } else {
        parts.push(
          hover.plus
            ? `\x1b[1;7m${focusOpen}${plusBody}\x1b[0m`
            : `\x1b[2m${theme.roles.secondary.open}${plusBody}${theme.roles.secondary.close}\x1b[22m`,
        );
      }
      col += PLUS_WIDTH;
    }
    return ansiTruncate(parts.join(""), width);
  }
}
