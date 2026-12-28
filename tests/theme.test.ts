import { describe, expect, it } from "vitest";
import { renderLine, renderLineWithHits } from "../src/render/style.js";
import {
  ANSI_THEME,
  BRAND_COLORS,
  BRAND_THEME,
  MONO_THEME,
  paintRole,
  resolveTheme,
  THEME_NAMES,
} from "../src/theme.js";

function luminance(hex: string): number {
  const clean = hex.replace(/^#/, "");
  const channels = [0, 2, 4].map(
    (offset) => Number.parseInt(clean.slice(offset, offset + 2), 16) / 255,
  );
  const linear = channels.map((value) =>
    value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4,
  );
  return 0.2126 * (linear[0] ?? 0) + 0.7152 * (linear[1] ?? 0) + 0.0722 * (linear[2] ?? 0);
}

function contrast(a: string, b: string): number {
  const high = Math.max(luminance(a), luminance(b));
  const low = Math.min(luminance(a), luminance(b));
  return (high + 0.05) / (low + 0.05);
}

describe("theme palette", () => {
  it("offers mono, ansi and brand themes with mono as the default", () => {
    expect(THEME_NAMES).toEqual(["mono", "ansi", "brand"]);
    expect(resolveTheme("mono", {}).name).toBe("mono");
    expect(resolveTheme("ansi", {}).name).toBe("ansi");
    expect(resolveTheme("brand", {}).name).toBe("brand");
  });

  it("forces mono under NO_COLOR and TERM=dumb", () => {
    expect(resolveTheme("ansi", { NO_COLOR: "1" }).name).toBe("mono");
    expect(resolveTheme("brand", { NO_COLOR: "" }).name).toBe("mono");
    expect(resolveTheme("brand", { TERM: "dumb" }).name).toBe("mono");
  });

  it("keeps brand token contrast at or above 4.5 for text on owned surfaces", () => {
    for (const foreground of [
      BRAND_COLORS.text,
      BRAND_COLORS.muted,
      BRAND_COLORS.green,
      BRAND_COLORS.cyan,
      BRAND_COLORS.amber,
      BRAND_COLORS.red,
      BRAND_COLORS.violet,
    ]) {
      for (const background of [BRAND_COLORS.void, BRAND_COLORS.panel, BRAND_COLORS.raised]) {
        expect(contrast(foreground, background)).toBeGreaterThanOrEqual(4.5);
      }
    }
    expect(contrast(BRAND_COLORS.text, BRAND_COLORS.selection)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(BRAND_COLORS.green, BRAND_COLORS.selection)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(BRAND_COLORS.ink, BRAND_COLORS.green)).toBeGreaterThanOrEqual(4.5);
  });

  it("applies ANsi16 accents to links, headings, rules and focus", () => {
    const link = renderLine("see [next][1]", {
      style: "text",
      links: [{ index: 1, text: "next", url: "https://ex.com/next" }],
      theme: ANSI_THEME,
    });
    expect(link).toContain("\x1b[96mnext\x1b[39m");
    expect(renderLine("## Title", { style: "heading", links: [], theme: ANSI_THEME })).toContain(
      "\x1b[92m",
    );
    expect(renderLine("---", { style: "rule", links: [], theme: ANSI_THEME })).toContain(
      "\x1b[37m",
    );
    const focused = renderLineWithHits("see [next][1]", {
      style: "text",
      links: [{ index: 1, text: "next", url: "https://ex.com/next" }],
      focusedLink: 1,
      theme: ANSI_THEME,
    });
    expect(focused.text).toContain("\x1b[1;7m\x1b[92mnext");
  });

  it("applies brand truecolor tokens and leaves mono free of color SGR", () => {
    const brand = renderLine("see [next][1]", {
      style: "text",
      links: [{ index: 1, text: "next", url: "https://ex.com/next" }],
      theme: BRAND_THEME,
    });
    expect(brand).toContain("\x1b[38;2;121;221;240m");
    expect(renderLine("## Title", { style: "heading", links: [], theme: BRAND_THEME })).toContain(
      "\x1b[38;2;102;245;163m",
    );
    expect(paintRole(BRAND_THEME, "surface", "x")).toBe("\x1b[48;2;16;27;22mx\x1b[49m");
    const mono = renderLine("see [next][1]", {
      style: "text",
      links: [{ index: 1, text: "next", url: "https://ex.com/next" }],
      theme: MONO_THEME,
    });
    expect(mono).not.toMatch(
      new RegExp(`${String.fromCharCode(27)}\\[(?:3[0-7]|9[0-7]|38;|48;|39m|49m)[0-9;]*m`),
    );
  });
});
