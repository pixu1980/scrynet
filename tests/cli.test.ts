import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { parseCliArgs, runCli } from "../src/index.js";
import { saveSession } from "../src/state/state.js";

const startupClock = { value: 0 };

function article() {
  return {
    title: "Test Page",
    html: "<p>Hello world</p>",
    text: "Hello world",
    links: [],
    images: [],
  };
}

function capture() {
  const out: string[] = [];
  const err: string[] = [];
  return {
    out,
    err,
    write: (text: string) => {
      out.push(text);
    },
    writeError: (text: string) => {
      err.push(text);
    },
  };
}

describe("parseCliArgs", () => {
  it("recognizes help, version, url and export", () => {
    expect(parseCliArgs(["--help"])).toEqual({
      help: true,
      version: false,
      exportUrl: null,
      dumpUrl: null,
      json: false,
      format: "md",
      exportBookmarks: null,
      importBookmarksFile: null,
      bookmarkFormat: null,
      completions: null,
      man: false,
      url: null,
    });
    expect(parseCliArgs(["-v"])).toMatchObject({ version: true });
    expect(parseCliArgs(["example.com"])).toMatchObject({ url: "example.com" });
    expect(parseCliArgs(["--export", "https://ex.com/a"])).toMatchObject({
      exportUrl: "https://ex.com/a",
    });
    expect(parseCliArgs(["--export=https://ex.com/a"])).toMatchObject({
      exportUrl: "https://ex.com/a",
    });
  });

  it("rejects missing or unknown arguments", () => {
    expect(() => parseCliArgs(["--export"])).toThrow(/--export/);
    expect(() => parseCliArgs(["--nope"])).toThrow(/Unknown/);
  });
});

describe("runCli", () => {
  it("prints the version", async () => {
    const io = capture();
    const code = await runCli(["--version"], io);
    expect(code).toBe(0);
    expect(io.out.join("")).toBe("0.1.0\n");
  });

  it("prints usage on --help", async () => {
    const io = capture();
    const code = await runCli(["--help"], io);
    expect(code).toBe(0);
    expect(io.out.join("")).toContain("Usage: scrynet [options] [url]");
    expect(io.out.join("")).toContain("--export");
  });

  it("exports clean markdown with --export", async () => {
    const io = capture();
    const code = await runCli(["--export", "https://ex.com/a"], {
      ...io,
      env: { XDG_STATE_HOME: mkdtempSync(join(tmpdir(), "scrynet-cli-")) },
      home: "/home/u",
      loadPageImpl: async (url) => ({
        url,
        article: article(),
        usedHeadless: false,
      }),
    });
    expect(code).toBe(0);
    expect(io.out.join("")).toContain("# Test Page");
    expect(io.out.join("")).toContain("Hello world");
  });

  it("exports multi-line code blocks with indentation and blank lines", async () => {
    const io = capture();
    const code = await runCli(["--export", "https://ex.com/code"], {
      ...io,
      env: { XDG_STATE_HOME: mkdtempSync(join(tmpdir(), "scrynet-cli-")) },
      home: "/home/u",
      loadPageImpl: async (url) => ({
        url,
        article: {
          ...article(),
          html: "<pre><code>line one\n  line two\n\nline four</code></pre>",
          text: "line one line two line four",
        },
        usedHeadless: false,
      }),
    });
    expect(code).toBe(0);
    const output = io.out.join("");
    expect(output).toContain("```\nline one\n  line two\n\nline four\n```");
  });

  it("reports export failures on stderr with exit code 1", async () => {
    const io = capture();
    const code = await runCli(["--export", "https://ex.com/a"], {
      ...io,
      env: { XDG_STATE_HOME: mkdtempSync(join(tmpdir(), "scrynet-cli-")) },
      home: "/home/u",
      loadPageImpl: async () => {
        throw new Error("fetch refused");
      },
    });
    expect(code).toBe(1);
    expect(io.err.join("")).toContain("fetch refused");
  });

  it("refuses to browse without a TTY", async () => {
    const io = capture();
    const code = await runCli(["https://ex.com/a"], {
      ...io,
      env: { XDG_STATE_HOME: mkdtempSync(join(tmpdir(), "scrynet-cli-")) },
      home: "/home/u",
      isTTY: false,
    });
    expect(code).toBe(1);
    expect(io.err.join("")).toContain("interactive terminal");
  });

  it("opens the given URL and hands control to the terminal loop", async () => {
    const io = capture();
    const seen: string[] = [];
    const terminal = vi.fn(async () => {});
    const code = await runCli(["https://ex.com/a"], {
      ...io,
      env: { XDG_STATE_HOME: mkdtempSync(join(tmpdir(), "scrynet-cli-")) },
      home: "/home/u",
      isTTY: true,
      startupOutput: { isTTY: true, columns: 80, write: () => {} },
      now: () => startupClock.value,
      sleep: async (ms: number) => {
        startupClock.value += ms;
      },
      loadPageImpl: async (url) => {
        seen.push(url);
        return { url, article: article(), usedHeadless: false };
      },
      runTerminalImpl: terminal,
    });
    expect(code).toBe(0);
    expect(seen).toEqual(["https://ex.com/a"]);
    expect(terminal).toHaveBeenCalled();
  });

  it("starts in the address bar when no URL is given", async () => {
    const io = capture();
    let mode = "";
    const code = await runCli([], {
      ...io,
      env: { XDG_STATE_HOME: mkdtempSync(join(tmpdir(), "scrynet-cli-")) },
      home: "/home/u",
      isTTY: true,
      startupOutput: { isTTY: true, columns: 80, write: () => {} },
      now: () => startupClock.value,
      sleep: async (ms: number) => {
        startupClock.value += ms;
      },
      loadPageImpl: async (url) => ({ url, article: article(), usedHeadless: false }),
      runTerminalImpl: async (app) => {
        mode = app.mode;
      },
    });
    expect(code).toBe(0);
    expect(mode).toBe("address");
  });
});

describe("runCli session restore", () => {
  it("restores all saved tabs and loads the active one on startup", async () => {
    const env = { XDG_STATE_HOME: mkdtempSync(join(tmpdir(), "scrynet-cli-restore-")) };
    saveSession(
      {
        tabs: [
          {
            url: "https://ex.com/a",
            title: "A",
            history: ["https://ex.com/a"],
            historyIndex: 0,
            scroll: 0,
          },
          {
            url: "https://ex.com/b",
            title: "B",
            history: ["https://ex.com/b"],
            historyIndex: 0,
            scroll: 0,
          },
        ],
        active: 1,
      },
      env,
      "/home/u",
    );
    const io = capture();
    const loaded: string[] = [];
    let tabCount = 0;
    let activeUrl = "";
    const code = await runCli([], {
      ...io,
      env,
      home: "/home/u",
      isTTY: true,
      startupOutput: { isTTY: true, columns: 80, write: () => {} },
      now: () => startupClock.value,
      sleep: async (ms: number) => {
        startupClock.value += ms;
      },
      loadPageImpl: async (url) => {
        loaded.push(url);
        return { url, article: article(), usedHeadless: false };
      },
      runTerminalImpl: async (app) => {
        tabCount = app.tabs.length;
        activeUrl = app.activeTab.url;
      },
    });
    expect(code).toBe(0);
    expect(tabCount).toBe(2);
    expect(activeUrl).toBe("https://ex.com/b");
    expect(loaded).toEqual(["https://ex.com/b"]);
  });
});
