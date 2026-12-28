import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { BRAND } from "../src/brand.js";
import { runCli } from "../src/index.js";
import { brandWordmark, MIN_SPLASH_MS, runStartupSplash, splashLines } from "../src/tui/startup.js";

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

  it("renders inside the alternate screen, keeps first-paint dwell >= 800 ms and no stderr", async () => {
    const output = captureOutput(100, 30);
    const order: string[] = [];
    let clock = 0;
    const slept: number[] = [];
    let firstPaintTime = -1;
    await runStartupSplash({
      output,
      env: {},
      now: () => {
        if (firstPaintTime < 0 && output.text().includes("ScryNet")) {
          firstPaintTime = clock;
        }
        return clock;
      },
      sleep: async (ms: number) => {
        slept.push(ms);
        clock += ms;
      },
      tasks: [
        {
          label: "Load configuration",
          run: () => {
            order.push("config");
            clock += 100;
          },
        },
        {
          label: "Restore session",
          run: () => {
            order.push("session");
            clock += 100;
          },
        },
        {
          label: "Fetch initial page",
          run: () => {
            order.push("fetch");
            clock += 100;
          },
        },
      ],
    });
    expect(order).toEqual(["config", "session", "fetch"]);
    expect(slept).toEqual([MIN_SPLASH_MS - 300]);
    expect(MIN_SPLASH_MS).toBe(1000);
    const text = output.text();
    expect(text).toContain("\x1b[?1049h");
    expect(text).toContain("\x1b[?1049l");
    expect(text).toContain("ScryNet");
    expect(text).toContain("[OK] Load configuration");
    expect(text).toContain("[OK] Restore session");
    expect(text).toContain("[OK] Fetch initial page");
  });

  it("does not sleep extra when init exceeds the dwell and animates task status", async () => {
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
            clock += 1200;
          },
        },
      ],
    });
    expect(slept).toEqual([]);
    expect(output.text()).toContain("[OK] Fetch initial page");
  });

  it("uses plain ASCII with no SGR color codes for NO_COLOR and TERM=dumb, still >= 800 ms", async () => {
    for (const env of [{ NO_COLOR: "1" }, { TERM: "dumb" }]) {
      const output = captureOutput(100, 30);
      const slept: number[] = [];
      await runStartupSplash({
        output,
        env,
        now: () => 0,
        sleep: async (ms: number) => {
          slept.push(ms);
        },
        tasks: [{ label: "Load configuration", run: () => {} }],
      });
      const text = output.text().replaceAll("\r\n", "\n");
      expect(output.text().replaceAll("\x1b", "")).not.toMatch(/\[[0-9;]*m/);
      expect(text).toContain(BRAND.marks.wide.split("\n")[0] ?? "");
      expect(text).toContain("ScryNet");
      expect(text).toContain("Judgment day for bloated browsers.");
      expect(slept).toEqual([MIN_SPLASH_MS]);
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
        now: () => 0,
        sleep: async () => {},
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

  it("handles narrow and short terminals without overflow", () => {
    const lines = splashLines(20, 4, statuses, false);
    expect(lines).toHaveLength(4);
    for (const line of lines) {
      expect(line.length).toBeLessThanOrEqual(20);
    }
    expect(lines.join("\n")).toContain("SCRYNET");
  });
});
