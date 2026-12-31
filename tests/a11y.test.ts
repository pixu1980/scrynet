import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { defaultConfig } from "../src/config/config.js";
import type { ExtractedPage } from "../src/extract/readability.js";
import {
  ANSI_THEME,
  BRAND_COLORS,
  BRAND_THEME,
  contrastRatio,
  MONO_THEME,
  THEME_NAMES,
} from "../src/theme.js";
import { App } from "../src/tui/app.js";

function article(): ExtractedPage {
  return {
    title: "Line Page",
    html: "<p>first line</p><p>second line</p><p>third line</p>",
    text: "first line second line third line",
    links: [],
    images: [],
  };
}

describe("theme contrast", () => {
  it("keeps brand foreground roles at WCAG AA contrast over surfaces", () => {
    const foregrounds = [
      BRAND_COLORS.text,
      BRAND_COLORS.muted,
      BRAND_COLORS.green,
      BRAND_COLORS.cyan,
      BRAND_COLORS.amber,
      BRAND_COLORS.red,
      BRAND_COLORS.violet,
    ];
    for (const background of [BRAND_COLORS.void, BRAND_COLORS.panel, BRAND_COLORS.raised]) {
      for (const foreground of foregrounds) {
        expect(contrastRatio(foreground, background)).toBeGreaterThanOrEqual(4.5);
      }
    }
    expect(contrastRatio(BRAND_COLORS.ink, BRAND_COLORS.green)).toBeGreaterThanOrEqual(4.5);
  });

  it("exposes all three themes with expected color behavior", () => {
    expect(THEME_NAMES).toEqual(["mono", "ansi", "brand"]);
    expect(MONO_THEME.colored).toBe(false);
    expect(MONO_THEME.roles.foreground.open).toBe("");
    expect(ANSI_THEME.colored).toBe(true);
    expect(ANSI_THEME.roles.brand.open).toContain("\x1b[");
    expect(BRAND_THEME.colored).toBe(true);
    expect(BRAND_THEME.roles.surface.open).toContain("\x1b[48;2;");
    for (const role of Object.values(BRAND_THEME.roles)) {
      if (role.open.length > 0) {
        expect(role.close.length).toBeGreaterThan(0);
      }
    }
  });
});

describe("screen-reader line mode and contextual help", () => {
  it("shows one document line at a time and advances line by line", async () => {
    const env = { XDG_STATE_HOME: mkdtempSync(join(tmpdir(), "scrynet-a11y-")) };
    const app = new App({
      config: defaultConfig(),
      env,
      home: "/home/u",
      width: 100,
      height: 20,
      protocol: "none",
      now: () => 1000,
      loadPageImpl: async (url) => ({ url, article: article(), usedHeadless: false }),
    });
    await app.openUrl("https://ex.com/a");
    const normalRows = app.render().filter((row) => row.text.includes("first line"));
    expect(normalRows.length).toBeGreaterThanOrEqual(1);
    app.handleKeys("s");
    // Navigate to Reading section rows: screenReader is row index 19.
    app.handleKeys("\x1b[F");
    app.handleKeys("\x1b[H");
    for (let i = 0; i < 19; i += 1) {
      app.handleKeys("\x1b[B");
    }
    app.handleKeys(" ");
    expect(app.settings.screenReader).toBe(true);
    app.handleKeys("\x1b");
    const visible = app.render();
    const content = visible
      .slice(4, 18)
      .map((row) => row.text.trim())
      .filter((text) => text.length > 0);
    expect(content).toHaveLength(1);
    expect(visible.at(-1)?.text).toContain("line 1/");
    const firstLine = content[0];
    app.handleKeys("j");
    const nextContent = app
      .render()
      .slice(4, 18)
      .map((row) => row.text.trim())
      .filter((text) => text.length > 0);
    expect(nextContent[0]).not.toBe(firstLine);
    expect(app.render().at(-1)?.text).toContain("line 2/");
  });

  it("help lists palette, find, reader, read later, link and block actions", () => {
    const env = { XDG_STATE_HOME: mkdtempSync(join(tmpdir(), "scrynet-help-")) };
    const app = new App({
      config: defaultConfig(),
      env,
      home: "/home/u",
      width: 100,
      height: 30,
      protocol: "none",
      loadPageImpl: async (url) => ({ url, article: article(), usedHeadless: false }),
    });
    app.handleKeys("?");
    const help = app
      .render()
      .map((row) => row.text)
      .join("\n");
    for (const needle of [
      "Ctrl-K",
      "command palette",
      "Ctrl-F",
      "find bar",
      "bookmarks manager",
      "history manager",
      "R toggle reader/full",
      "read later",
      "copy focused link URL",
      "open focused link in system browser",
      "code/table block",
      "private tab",
    ]) {
      expect(help).toContain(needle);
    }
  });
});
