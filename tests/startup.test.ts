import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { BRAND } from "../src/brand.js";
import { runCli } from "../src/index.js";
import {
  brandWordmark,
  MIN_SPLASH_MS,
  runStartupScreen,
  startupBanner,
} from "../src/tui/startup.js";

function captureOutput(columns = 80) {
  const chunks: string[] = [];
  return {
    chunks,
    isTTY: true,
    columns,
    write: (text: string) => {
      chunks.push(text);
    },
    text: () => chunks.join(""),
  };
}

describe("branded startup screen", () => {
  it("picks wide, compact or micro wordmark by width with tagline", () => {
    expect(brandWordmark(100)).toBe(BRAND.marks.wide);
    expect(brandWordmark(40)).toBe(BRAND.marks.compact);
    expect(brandWordmark(20)).toBe(BRAND.marks.micro);
    const banner = startupBanner(100, false);
    expect(banner).toContain(BRAND.marks.wide);
    expect(banner).toContain("Judgment day for bloated browsers.");
  });

  it("runs real tasks, prints OK lines and waits the minimum 500 ms dwell", async () => {
    const output = captureOutput();
    const order: string[] = [];
    let clock = 1000;
    const slept: number[] = [];
    await runStartupScreen({
      output,
      env: {},
      now: () => clock,
      sleep: async (ms) => {
        slept.push(ms);
        clock += ms;
      },
      tasks: [
        {
          label: "Load configuration",
          run: () => {
            order.push("config");
            return "cfg";
          },
        },
        {
          label: "Restore session",
          run: async () => {
            order.push("session");
            return "sess";
          },
        },
        {
          label: "Fetch initial page",
          run: async () => {
            order.push("fetch");
          },
        },
      ],
    });
    expect(order).toEqual(["config", "session", "fetch"]);
    expect(slept).toEqual([MIN_SPLASH_MS]);
    const text = output.text();
    expect(text).toContain("ScryNet");
    expect(text).toContain("Judgment day for bloated browsers.");
    expect(text).toContain("[OK] Load configuration");
    expect(text).toContain("[OK] Restore session");
    expect(text).toContain("[OK] Fetch initial page");
  });

  it("does not sleep extra when initializers already exceed 500 ms", async () => {
    const output = captureOutput();
    let clock = 0;
    const slept: number[] = [];
    await runStartupScreen({
      output,
      env: {},
      now: () => clock,
      sleep: async (ms) => {
        slept.push(ms);
        clock += ms;
      },
      tasks: [
        {
          label: "Fetch initial page",
          run: async () => {
            clock += 700;
          },
        },
      ],
    });
    expect(slept).toEqual([]);
  });

  it("uses a plain ASCII banner without ANSI for NO_COLOR and TERM=dumb but still dwells 500 ms", async () => {
    for (const env of [{ NO_COLOR: "1" }, { TERM: "dumb" }]) {
      const output = captureOutput(100);
      const slept: number[] = [];
      await runStartupScreen({
        output,
        env,
        now: () => 0,
        sleep: async (ms) => {
          slept.push(ms);
        },
        tasks: [{ label: "Load configuration", run: () => {} }],
      });
      const text = output.text();
      expect(text).not.toContain("\x1b");
      expect(text).toContain(BRAND.marks.wide);
      expect(text).toContain("Judgment day for bloated browsers.");
      expect(slept).toEqual([MIN_SPLASH_MS]);
    }
  });

  it("reports failures and propagates the error", async () => {
    const output = captureOutput();
    await expect(
      runStartupScreen({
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
  });
});

describe("CLI startup integration", () => {
  function baseDeps() {
    const env = { XDG_STATE_HOME: mkdtempSync(join(tmpdir(), "scrynet-startup-")) };
    const startup = captureOutput(80);
    const out: string[] = [];
    return {
      env,
      startup,
      out,
      deps: {
        env,
        home: "/home/u",
        isTTY: true,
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
        writeError: () => {},
        runTerminalImpl: async () => {},
      },
    };
  }

  it("shows the splash with real tasks on interactive TUI launch", async () => {
    const { deps, startup } = baseDeps();
    const code = await runCli(["https://ex.com/a"], deps);
    expect(code).toBe(0);
    const text = startup.text();
    expect(text).toContain("ScryNet");
    expect(text).toContain("[OK] Load configuration");
    expect(text).toContain("[OK] Restore session");
    expect(text).toContain("[OK] Fetch initial page");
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

    const nonTTY = baseDeps();
    nonTTY.deps.isTTY = false;
    expect(await runCli(["https://ex.com/a"], nonTTY.deps)).toBe(1);
    expect(nonTTY.startup.chunks).toEqual([]);
  });
});
