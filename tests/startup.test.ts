import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { BRAND } from "../src/brand.js";
import { runCli } from "../src/index.js";
import { defaultSettings, saveSession, saveSettings } from "../src/state/state.js";
import type { App } from "../src/tui/app.js";
import {
  brandWordmark,
  MIN_SPLASH_MS,
  runStartupSplash,
  splashLines,
  visibleTaskCount,
} from "../src/tui/startup.js";

function captureOutput(columns = 80, rows = 24, isTTY = true) {
  const chunks: string[] = [];
  return {
    chunks,
    isTTY,
    columns,
    rows,
    write: (text: string) => {
      chunks.push(text);
    },
    text: () => chunks.join(""),
  };
}

const THREE_TASKS = ["Load configuration", "Restore session", "Fetch initial page"] as const;
const ANIMATION_TICK_TOLERANCE = 200;

describe("ScryNet TUI loading view", () => {
  it("picks wide, compact or micro wordmark by width with ScryNet and tagline", () => {
    expect(brandWordmark(100)).toBe(BRAND.marks.wide);
    expect(brandWordmark(40)).toBe(BRAND.marks.compact);
    expect(brandWordmark(20)).toBe(BRAND.marks.micro);
    const lines = splashLines(
      100,
      30,
      [{ label: "Load configuration", state: "ok", spinner: "|" }],
      false,
    );
    const text = lines.join("\n");
    const logoFirst = BRAND.marks.wide.split("\n")[0] ?? "";
    expect(text).toContain(logoFirst);
    expect(text).toContain("ScryNet");
    expect(text).toContain("Judgment day for bloated browsers.");
    expect(text).toContain("[OK] Load configuration");
  });

  it("stagger-reveals one task at a time across a 2000 ms minimum", async () => {
    const output = captureOutput(100, 30);
    const writes: { text: string; at: number }[] = [];
    let clock = 0;
    const target = {
      ...output,
      write: (text: string) => {
        output.chunks.push(text);
        writes.push({ text, at: clock });
      },
    };
    const order: string[] = [];
    const slept: number[] = [];
    let firstPaintAt = -1;
    await runStartupSplash({
      output: target,
      env: {},
      now: () => {
        if (firstPaintAt < 0 && output.text().includes("ScryNet")) {
          firstPaintAt = clock;
        }
        return clock;
      },
      sleep: async (ms: number) => {
        slept.push(ms);
        clock += ms;
      },
      tasks: THREE_TASKS.map((label) => ({
        label,
        run: () => {
          order.push(label);
        },
      })),
    });
    expect(order).toEqual([...THREE_TASKS]);
    expect(MIN_SPLASH_MS).toBe(2000);
    expect(clock - firstPaintAt).toBeGreaterThanOrEqual(MIN_SPLASH_MS);
    expect(slept.reduce((total, ms) => total + ms, 0)).toBeGreaterThanOrEqual(MIN_SPLASH_MS);
    expect(slept.every((ms) => ms === 100)).toBe(true);

    const frames = writes.filter((write) => write.text.startsWith("\x1b[H"));
    expect(frames.length).toBeGreaterThan(3);
    const visible = (frame: string) => THREE_TASKS.map((label) => frame.includes(label));
    expect(visible(frames[0]?.text ?? "")).toEqual([true, false, false]);
    expect(frames[0]?.text).toContain("[ ] Load configuration");
    const secondFrame = frames.find((frame) => frame.text.includes("Restore session"));
    const thirdFrame = frames.find((frame) => frame.text.includes("Fetch initial page"));
    expect(secondFrame).toBeDefined();
    expect(thirdFrame).toBeDefined();
    expect(visible(secondFrame?.text ?? "")).toEqual([true, true, false]);
    expect(visible(thirdFrame?.text ?? "")).toEqual([true, true, true]);
    const interval = MIN_SPLASH_MS / THREE_TASKS.length;
    expect((secondFrame?.at ?? 0) - firstPaintAt).toBeGreaterThanOrEqual(Math.ceil(interval));
    expect((secondFrame?.at ?? 0) - firstPaintAt).toBeLessThan(2 * interval);
    expect((thirdFrame?.at ?? 0) - firstPaintAt).toBeGreaterThanOrEqual(Math.ceil(2 * interval));
    expect((thirdFrame?.at ?? 0) - firstPaintAt).toBeLessThanOrEqual(MIN_SPLASH_MS);

    const finalFrame = frames[frames.length - 1]?.text ?? "";
    expect(finalFrame).toContain("[OK] Load configuration");
    expect(finalFrame).toContain("[OK] Restore session");
    expect(finalFrame).toContain("[OK] Fetch initial page");
    const text = output.text();
    expect(text).toContain("\x1b[?1049h");
    expect(text).toContain("\x1b[?1049l");
  });

  it("computes staggered reveal thresholds", () => {
    expect(visibleTaskCount(0, 3, 2000)).toBe(1);
    expect(visibleTaskCount(666, 3, 2000)).toBe(1);
    expect(visibleTaskCount(667, 3, 2000)).toBe(2);
    expect(visibleTaskCount(1333, 3, 2000)).toBe(2);
    expect(visibleTaskCount(1334, 3, 2000)).toBe(3);
    expect(visibleTaskCount(2000, 3, 2000)).toBe(3);
    expect(visibleTaskCount(0, 0, 2000)).toBe(0);
  });

  it("reveals a single running task spin while real init is pending", async () => {
    const output = captureOutput();
    const frames: string[] = [];
    let clock = 0;
    const target = {
      ...output,
      write: (text: string) => {
        output.chunks.push(text);
        if (text.startsWith("\x1b[H")) {
          frames.push(text);
        }
      },
    };
    let release: (() => void) | undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    await runStartupSplash({
      output: target,
      env: {},
      now: () => clock,
      sleep: async (ms: number) => {
        clock += ms;
        if (clock >= 300) {
          release?.();
        }
      },
      tasks: [{ label: "Fetch initial page", run: () => gate }],
    });
    expect(clock).toBeGreaterThanOrEqual(MIN_SPLASH_MS);
    const spinners = ["|", "/", "-", "\\"].filter((glyph) =>
      frames.some((frame) => frame.includes(`[${glyph}] Fetch initial page`)),
    );
    expect(spinners.length).toBeGreaterThanOrEqual(2);
    expect(frames[frames.length - 1]).toContain("[OK] Fetch initial page");
  });

  it("still waits for real init slower than the 2000 ms animation", async () => {
    const output = captureOutput();
    let clock = 0;
    const slept: number[] = [];
    await runStartupSplash({
      output,
      env: {},
      now: () => clock,
      sleep: async (ms: number) => {
        slept.push(ms);
        clock += ms;
      },
      tasks: [
        {
          label: "Fetch initial page",
          run: async () => {
            clock += 2500;
            await Promise.resolve();
          },
        },
      ],
    });
    expect(clock).toBeGreaterThanOrEqual(2500);
    expect(slept.reduce((total, ms) => total + ms, 0)).toBeLessThanOrEqual(
      ANIMATION_TICK_TOLERANCE,
    );
    expect(output.text()).toContain("[OK] Fetch initial page");
  });

  it("uses plain ASCII with no SGR color codes for NO_COLOR and TERM=dumb, still >= 2000 ms", async () => {
    for (const env of [{ NO_COLOR: "1" }, { TERM: "dumb" }]) {
      const output = captureOutput(100, 30);
      let clock = 0;
      const slept: number[] = [];
      await runStartupSplash({
        output,
        env,
        now: () => clock,
        sleep: async (ms: number) => {
          slept.push(ms);
          clock += ms;
        },
        tasks: [{ label: "Load configuration", run: () => {} }],
      });
      const text = output.text().replaceAll("\r\n", "\n");
      expect(output.text().replaceAll("\x1b", "")).not.toMatch(/\[[0-9;]*m/);
      expect(text).toContain(BRAND.marks.wide.split("\n")[0] ?? "");
      expect(text).toContain("ScryNet");
      expect(text).toContain("Judgment day for bloated browsers.");
      expect(slept.reduce((total, ms) => total + ms, 0)).toBeGreaterThanOrEqual(MIN_SPLASH_MS);
    }
  });

  it("produces zero escape bytes when output is not a TTY", async () => {
    for (const isTTY of [undefined, false]) {
      const base = captureOutput(80, 24, false);
      const { isTTY: _omitted, ...rest } = base;
      const output = isTTY === undefined ? rest : { ...rest, isTTY: false };
      const slept: number[] = [];
      await runStartupSplash({
        output,
        env: {},
        now: () => 0,
        sleep: async (ms: number) => {
          slept.push(ms);
        },
        tasks: [{ label: "Load configuration", run: () => {} }],
      });
      expect(output.text()).not.toContain("\x1b");
      expect(output.text()).toContain("[OK] Load configuration");
      expect(slept).toEqual([MIN_SPLASH_MS]);
    }
  });

  it("reports failures in the loading view and propagates the error", async () => {
    const output = captureOutput();
    await expect(
      runStartupSplash({
        output,
        env: {},
        now: () => 0,
        sleep: async () => {},
        tasks: [
          {
            label: "Fetch initial page",
            run: () => {
              throw new Error("network down");
            },
          },
        ],
      }),
    ).rejects.toThrow("network down");
    expect(output.text()).toContain("[FAIL] Fetch initial page");
    expect(output.text()).toContain("\x1b[?1049l");
  });
});

describe("CLI TUI splash integration", () => {
  function baseDeps(isTTY = true) {
    const env = { XDG_STATE_HOME: mkdtempSync(join(tmpdir(), "scrynet-startup-")) };
    const startup = captureOutput(80, 24);
    const out: string[] = [];
    const err: string[] = [];
    const clock = { value: 0 };
    return {
      env,
      startup,
      out,
      err,
      deps: {
        env,
        home: "/home/u",
        isTTY,
        startupOutput: startup,
        now: () => clock.value,
        sleep: async (ms: number) => {
          clock.value += ms;
        },
        loadPageImpl: vi.fn(async (url: string) => ({
          url,
          article: { title: "T", html: "<p>x</p>", text: "x", links: [], images: [] },
          usedHeadless: false,
        })),
        write: (text: string) => {
          out.push(text);
        },
        writeError: (text: string) => {
          err.push(text);
        },
        runTerminalImpl: async () => {},
      },
    };
  }

  it("shows full-screen TUI splash in alternate screen with real tasks, nothing on stderr", async () => {
    const { deps, startup, err } = baseDeps();
    const code = await runCli(["https://ex.com/a"], deps);
    expect(code).toBe(0);
    const text = startup.text();
    expect(text).toContain("\x1b[?1049h");
    expect(text).toContain("ScryNet");
    expect(text).toContain("[OK] Load configuration");
    expect(text).toContain("[OK] Restore session");
    expect(text).toContain("[OK] Fetch initial page");
    expect(err.join("")).toBe("");
    expect(deps.loadPageImpl).toHaveBeenCalledWith("https://ex.com/a", expect.anything());
  });

  it("never shows the splash for --export, --help, --version or non-TTY", async () => {
    const exportRun = baseDeps();
    expect(await runCli(["--export", "https://ex.com/a"], exportRun.deps)).toBe(0);
    expect(exportRun.startup.chunks).toEqual([]);

    const helpRun = baseDeps();
    expect(await runCli(["--help"], helpRun.deps)).toBe(0);
    expect(helpRun.startup.chunks).toEqual([]);

    const versionRun = baseDeps();
    expect(await runCli(["--version"], versionRun.deps)).toBe(0);
    expect(versionRun.startup.chunks).toEqual([]);

    const nonTTY = baseDeps(false);
    expect(await runCli(["https://ex.com/a"], nonTTY.deps)).toBe(1);
    expect(nonTTY.startup.chunks).toEqual([]);
  });
});

describe("CLI settings startup integration", () => {
  function baseDeps() {
    const env = { XDG_STATE_HOME: mkdtempSync(join(tmpdir(), "scrynet-start-settings-")) };
    const startup = captureOutput(80, 24);
    const clock = { value: 0 };
    return {
      env,
      startup,
      deps: {
        env,
        home: "/home/u",
        isTTY: true,
        startupOutput: startup,
        now: () => clock.value,
        sleep: async (ms: number) => {
          clock.value += ms;
        },
        loadPageImpl: vi.fn(async (url: string) => ({
          url,
          article: { title: "T", html: "<p>x</p>", text: "x", links: [], images: [] },
          usedHeadless: false,
        })),
        write: () => {},
        writeError: () => {},
        runTerminalImpl: async (_app: App) => {},
      },
    };
  }

  it("does not restore saved tabs when restoreSession is false", async () => {
    const run = baseDeps();
    saveSession(
      {
        tabs: [
          {
            url: "https://saved.example/x",
            title: "Saved",
            history: ["https://saved.example/x"],
            historyIndex: 0,
            scroll: 0,
          },
        ],
        active: 0,
      },
      run.env,
      "/home/u",
    );
    saveSettings({ ...defaultSettings(), restoreSession: false }, run.env, "/home/u");
    const seen: { url: string; mode: string }[] = [];
    run.deps.runTerminalImpl = async (app) => {
      seen.push({ url: app.activeTab.url, mode: app.mode });
    };
    expect(await runCli([], run.deps)).toBe(0);
    expect(run.deps.loadPageImpl).not.toHaveBeenCalled();
    expect(seen[0]?.url).toBe("");
    expect(seen[0]?.mode).toBe("address");
  });

  it("opens startPage on startup when there is no session to restore", async () => {
    const run = baseDeps();
    saveSettings(
      {
        ...defaultSettings(),
        restoreSession: false,
        startPage: "https://start.example/home",
      },
      run.env,
      "/home/u",
    );
    let activeUrl = "";
    run.deps.runTerminalImpl = async (app) => {
      activeUrl = app.activeTab.url;
    };
    expect(await runCli([], run.deps)).toBe(0);
    expect(run.deps.loadPageImpl).toHaveBeenCalledWith(
      "https://start.example/home",
      expect.anything(),
    );
    expect(activeUrl).toBe("https://start.example/home");
  });

  it("reduces splash motion from persisted settings", async () => {
    const run = baseDeps();
    saveSettings({ ...defaultSettings(), reducedMotion: true }, run.env, "/home/u");
    expect(await runCli(["https://ex.com/a"], run.deps)).toBe(0);
    const frame = run.startup.chunks.find((chunk) => chunk.startsWith("\x1b[H"));
    expect(frame).toContain("Load configuration");
    expect(frame).toContain("Restore session");
    expect(frame).toContain("Fetch initial page");
  });
});

describe("centered TUI loading layout", () => {
  const statuses = [{ label: "Load configuration", state: "ok" as const, spinner: "|" }];

  it("centers the block horizontally and vertically at 80x24", () => {
    const lines = splashLines(80, 24, statuses, false);
    expect(lines).toHaveLength(24);
    const firstNonEmpty = lines.findIndex((line) => line.trim().length > 0);
    expect(firstNonEmpty).toBeGreaterThan(0);
    const logoFirst = BRAND.marks.wide.split("\n")[0] ?? "";
    const blockWidth = Math.max(
      ...BRAND.marks.wide.split("\n").map((line) => line.length),
      BRAND.name.length,
      BRAND.tagline.length,
      7 + (statuses[0]?.label.length ?? 0),
    );
    const left = Math.floor((80 - blockWidth) / 2);
    expect(lines[firstNonEmpty]).toBe(`${" ".repeat(left)}${logoFirst}`);
    const nonEmpty = lines
      .map((line, index) => (line.trim().length > 0 ? index : -1))
      .filter((i) => i >= 0);
    const top = firstNonEmpty;
    const bottom = 23 - (nonEmpty[nonEmpty.length - 1] ?? 0);
    expect(Math.abs(top - bottom)).toBeLessThanOrEqual(1);
  });

  it("keeps centered layout stable while tasks are revealed one by one", () => {
    const revealStatuses = [
      { label: "Load configuration", state: "ok" as const, spinner: "|" },
      { label: "Restore session", state: "running" as const, spinner: "/" },
      { label: "Fetch initial page", state: "pending" as const, spinner: "|" },
    ];
    const first = splashLines(80, 24, revealStatuses, false, 1);
    const all = splashLines(80, 24, revealStatuses, false, 3);
    expect(first).toHaveLength(24);
    expect(all).toHaveLength(24);
    const firstTop = first.findIndex((line) => line.trim().length > 0);
    const allTop = all.findIndex((line) => line.trim().length > 0);
    expect(firstTop).toBe(allTop);
    expect(first[firstTop]).toBe(all[allTop]);
    const firstText = first.join("\n");
    const allText = all.join("\n");
    expect(firstText).toContain("[OK] Load configuration");
    expect(firstText).not.toContain("Restore session");
    expect(firstText).not.toContain("Fetch initial page");
    expect(allText).toContain("[/] Restore session");
    expect(allText).toContain("[ ] Fetch initial page");
    for (let index = firstTop; index < firstTop + 7; index += 1) {
      expect(first[index]).toBe(all[index]);
    }
  });

  it("handles narrow and short terminals without overflow", () => {
    const lines = splashLines(20, 4, statuses, false);
    expect(lines).toHaveLength(4);
    for (const line of lines) {
      expect(line.length).toBeLessThanOrEqual(20);
    }
    expect(lines.join("\n")).toContain("SCRYNET");
  });
});

describe("reduced motion startup splash", () => {
  it("shows all tasks at first paint with a static spinner", async () => {
    const output = captureOutput(80, 24);
    let clock = 0;
    let release: (() => void) | undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    await runStartupSplash({
      output,
      env: {},
      reducedMotion: true,
      now: () => clock,
      sleep: async (ms: number) => {
        clock += ms;
        if (clock >= MIN_SPLASH_MS) {
          release?.();
        }
      },
      tasks: [
        { label: "Load configuration", run: () => gate },
        { label: "Restore session", run: () => {} },
        { label: "Fetch initial page", run: () => {} },
      ],
    });
    const frames = output.chunks.filter((chunk) => chunk.startsWith("\x1b[H"));
    expect(frames[0]).toContain("Load configuration");
    expect(frames[0]).toContain("Restore session");
    expect(frames[0]).toContain("Fetch initial page");
    expect(frames.join("\n")).not.toContain("[/]");
    expect(frames.join("\n")).toContain("[|] Load configuration");
  });
});
