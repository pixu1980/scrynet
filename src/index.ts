#!/usr/bin/env node
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { completionScript, manPageText } from "./cli/completions.js";
import { loadConfig, type ScrynetConfig } from "./config/config.js";
import { type ExportFormat, renderExport } from "./export/formats.js";
import { type LoadedPage, loadPage } from "./fetch/pipeline.js";
import { detectImageProtocol, wrapTmuxPassthrough } from "./render/images.js";
import { articleToMarkdown } from "./render/markdown.js";
import {
  applyClearOnExit,
  effectiveConfig,
  exportBookmarksHtml,
  exportBookmarksJson,
  loadBookmarks,
  loadSession,
  loadSettings,
  mergeBookmarks,
  parseBookmarksHtml,
  parseBookmarksJson,
  type SessionState,
  saveBookmarks,
} from "./state/state.js";
import { App } from "./tui/app.js";
import { runStartupSplash, type StartupOutput } from "./tui/startup.js";
import { runTerminal, terminalSize } from "./tui/terminal.js";
import { VERSION } from "./version.js";

export interface CliArgs {
  readonly help: boolean;
  readonly version: boolean;
  readonly exportUrl: string | null;
  readonly dumpUrl: string | null;
  readonly json: boolean;
  readonly format: ExportFormat;
  readonly exportBookmarks: "json" | "html" | null;
  readonly importBookmarksFile: string | null;
  readonly bookmarkFormat: "json" | "html" | null;
  readonly completions: "bash" | "zsh" | "fish" | null;
  readonly man: boolean;
  readonly url: string | null;
}

export interface CliDeps {
  readonly env?: NodeJS.ProcessEnv;
  readonly home?: string;
  readonly isTTY?: boolean;
  readonly loadPageImpl?: (url: string, config: ScrynetConfig) => Promise<LoadedPage>;
  readonly write?: (text: string) => void;
  readonly writeError?: (text: string) => void;
  readonly runTerminalImpl?: (app: App) => Promise<void>;
  readonly startupOutput?: StartupOutput;
  readonly now?: () => number;
  readonly sleep?: (ms: number) => Promise<void>;
  readonly minStartupMs?: number;
}

const USAGE = `Usage: scrynet [options] [url]

Clean terminal browser: fetch a page over HTTP, strip ads and trackers,
extract the readable content and render it as markdown.

Options:
  --export <url>              print cleaned markdown/HTML/EPUB to stdout and exit
  --dump <url> [--json]       dump page content; --json prints structured fields
  --format <md|html|epub>     export format for --export/--dump
  --import-bookmarks <file>   import bookmarks from JSON or Netscape HTML
  --export-bookmarks <fmt>    print bookmarks as json or html
  --bookmark-format <fmt>     force bookmark import format json|html
  --completions <shell>       print bash, zsh or fish completion script
  --man                       print the scrynet man page
  --version, -v               print the version
  --help, -h                  show this help

TUI keys:
  Ctrl-K palette · o open URL · / Ctrl-F find · j/k d/u g/G scroll
  b/f back/forward · r reload · R reader/full · m bookmark · v bookmarks
  H history · s settings · E export · L/l read later · y copy link
  O open browser · C/c code/table blocks · P private tab · t/w/]/[ tabs
  1-9 follow link · ? help · q quit
`;

/** Parse process arguments; throws on unknown or incomplete options. */
export function parseCliArgs(argv: readonly string[]): CliArgs {
  let help = false;
  let version = false;
  let exportUrl: string | null = null;
  let dumpUrl: string | null = null;
  let json = false;
  let format: ExportFormat = "md";
  let exportBookmarks: "json" | "html" | null = null;
  let importBookmarksFile: string | null = null;
  let bookmarkFormat: "json" | "html" | null = null;
  let completions: "bash" | "zsh" | "fish" | null = null;
  let man = false;
  let url: string | null = null;
  const valueAfter = (index: number, flag: string): string => {
    const value = argv[index + 1];
    if (value === undefined || value.startsWith("-")) {
      throw new Error(`Missing value after ${flag}`);
    }
    return value;
  };
  const parseFormat = (value: string): ExportFormat => {
    if (value !== "md" && value !== "html" && value !== "epub") {
      throw new Error(`Unsupported export format: ${value}`);
    }
    return value;
  };
  const parseBookmarkFormat = (value: string): "json" | "html" => {
    if (value !== "json" && value !== "html") {
      throw new Error(`Unsupported bookmark format: ${value}`);
    }
    return value;
  };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index] ?? "";
    if (arg === "--help" || arg === "-h") {
      help = true;
    } else if (arg === "--version" || arg === "-v") {
      version = true;
    } else if (arg === "--json") {
      json = true;
    } else if (arg === "--man") {
      man = true;
    } else if (arg === "--export") {
      exportUrl = valueAfter(index, "--export");
      index += 1;
    } else if (arg.startsWith("--export=")) {
      const value = arg.slice("--export=".length);
      if (value.length === 0) {
        throw new Error("Missing URL after --export");
      }
      exportUrl = value;
    } else if (arg === "--dump") {
      dumpUrl = valueAfter(index, "--dump");
      index += 1;
    } else if (arg.startsWith("--dump=")) {
      const value = arg.slice("--dump=".length);
      if (value.length === 0) {
        throw new Error("Missing URL after --dump");
      }
      dumpUrl = value;
    } else if (arg === "--format") {
      format = parseFormat(valueAfter(index, "--format"));
      index += 1;
    } else if (arg.startsWith("--format=")) {
      format = parseFormat(arg.slice("--format=".length));
    } else if (arg === "--export-bookmarks") {
      exportBookmarks = parseBookmarkFormat(valueAfter(index, "--export-bookmarks"));
      index += 1;
    } else if (arg.startsWith("--export-bookmarks=")) {
      exportBookmarks = parseBookmarkFormat(arg.slice("--export-bookmarks=".length));
    } else if (arg === "--import-bookmarks") {
      importBookmarksFile = valueAfter(index, "--import-bookmarks");
      index += 1;
    } else if (arg.startsWith("--import-bookmarks=")) {
      importBookmarksFile = arg.slice("--import-bookmarks=".length);
    } else if (arg === "--bookmark-format") {
      bookmarkFormat = parseBookmarkFormat(valueAfter(index, "--bookmark-format"));
      index += 1;
    } else if (arg.startsWith("--bookmark-format=")) {
      bookmarkFormat = parseBookmarkFormat(arg.slice("--bookmark-format=".length));
    } else if (arg === "--completions") {
      const value = valueAfter(index, "--completions");
      if (value !== "bash" && value !== "zsh" && value !== "fish") {
        throw new Error(`Unsupported shell: ${value}`);
      }
      completions = value;
      index += 1;
    } else if (arg.startsWith("--completions=")) {
      const value = arg.slice("--completions=".length);
      if (value !== "bash" && value !== "zsh" && value !== "fish") {
        throw new Error(`Unsupported shell: ${value}`);
      }
      completions = value;
    } else if (arg.startsWith("-")) {
      throw new Error(`Unknown option: ${arg}`);
    } else if (url === null) {
      url = arg;
    } else {
      throw new Error(`Unexpected argument: ${arg}`);
    }
  }
  return {
    help,
    version,
    exportUrl,
    dumpUrl,
    json,
    format,
    exportBookmarks,
    importBookmarksFile,
    bookmarkFormat,
    completions,
    man,
    url,
  };
}

/** Run the CLI; resolves with the process exit code. */
export async function runCli(argv: readonly string[], deps: CliDeps = {}): Promise<number> {
  const env = deps.env ?? process.env;
  const home = deps.home ?? homedir();
  const write = deps.write ?? ((text: string) => process.stdout.write(text));
  const writeError = deps.writeError ?? ((text: string) => process.stderr.write(text));
  const loadPageImpl = deps.loadPageImpl ?? ((url, config) => loadPage(url, config));
  const isTTY = deps.isTTY ?? process.stdout.isTTY === true;

  let args: CliArgs;
  try {
    args = parseCliArgs(argv);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    writeError(`scrynet: ${reason}\n`);
    return 2;
  }

  if (args.help) {
    write(USAGE);
    return 0;
  }
  if (args.version) {
    write(`${VERSION}\n`);
    return 0;
  }
  if (args.man) {
    write(manPageText());
    return 0;
  }
  if (args.completions !== null) {
    write(completionScript(args.completions));
    return 0;
  }
  if (args.exportBookmarks !== null) {
    const bookmarks = loadBookmarks(env, home);
    write(
      `${args.exportBookmarks === "html" ? exportBookmarksHtml(bookmarks) : exportBookmarksJson(bookmarks)}\n`,
    );
    return 0;
  }
  if (args.importBookmarksFile !== null) {
    try {
      const text = readFileSync(args.importBookmarksFile, "utf8");
      const format =
        args.bookmarkFormat ?? (/\.html?$/i.test(args.importBookmarksFile) ? "html" : "json");
      const incoming = format === "html" ? parseBookmarksHtml(text) : parseBookmarksJson(text);
      const merged = mergeBookmarks(loadBookmarks(env, home), incoming);
      saveBookmarks(merged, env, home);
      write(`Imported ${incoming.length} bookmarks\n`);
      return 0;
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      writeError(`scrynet: ${reason}\n`);
      return 1;
    }
  }

  if (args.exportUrl !== null || args.dumpUrl !== null) {
    const targetUrl = args.dumpUrl ?? args.exportUrl;
    if (targetUrl === null) {
      return 2;
    }
    try {
      const config = loadConfig(env, home);
      const settings = loadSettings(env, home, config);
      const page = await loadPageImpl(targetUrl, effectiveConfig(config, settings, targetUrl));
      if (page.warning !== undefined) {
        writeError(`scrynet: warning: ${page.warning}\n`);
      }
      const markdown = articleToMarkdown(page.article);
      if (args.dumpUrl !== null && args.json) {
        const source = page.source ?? (page.usedHeadless ? "headless" : "http");
        write(
          `${JSON.stringify({
            url: page.url,
            title: page.article.title,
            markdown,
            text: page.article.text,
            links: page.article.links,
            images: page.article.images,
            source,
          })}\n`,
        );
        return 0;
      }
      if (args.format === "md") {
        write(`${markdown}\n`);
      } else {
        const content = renderExport(args.format, markdown, page.article.title, page.url);
        if (typeof content === "string") {
          write(content);
        } else {
          write(content.toString("latin1"));
        }
      }
      return 0;
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      writeError(`scrynet: ${reason}\n`);
      return 1;
    }
  }

  if (!isTTY) {
    writeError(
      "scrynet: requires an interactive terminal for browsing. Use --export <url> for plain markdown.\n",
    );
    return 1;
  }

  const size = terminalSize(process.stdout.columns, process.stdout.rows);
  let config: ScrynetConfig | null = null;
  let app: App | null = null;
  let session: SessionState = { tabs: [], active: 0 };
  let startupReducedMotion = false;
  try {
    const startupConfig = loadConfig(env, home);
    startupReducedMotion = loadSettings(env, home, startupConfig).reducedMotion;
  } catch {
    startupReducedMotion = false;
  }

  await runStartupSplash({
    output: deps.startupOutput ?? process.stdout,
    env,
    now: deps.now ?? Date.now,
    sleep:
      deps.sleep ??
      ((ms: number) =>
        new Promise((resolveSleep) => {
          setTimeout(resolveSleep, ms);
        })),
    ...(deps.minStartupMs === undefined ? {} : { minVisibleMs: deps.minStartupMs }),
    reducedMotion: startupReducedMotion,
    tasks: [
      {
        label: "Load configuration",
        run: () => {
          config = loadConfig(env, home);
          return config;
        },
      },
      {
        label: "Restore session",
        run: () => {
          if (config === null) {
            throw new Error("Configuration failed to load");
          }
          app = new App({
            config,
            env,
            home,
            width: size.cols,
            height: size.rows,
            loadPageImpl,
            protocol: detectImageProtocol(env, isTTY),
            clipboard: (text: string) => {
              const osc52 = `\x1b]52;c;${Buffer.from(text).toString("base64")}\x07`;
              process.stdout.write(
                (env.TMUX ?? "").length > 0 ? wrapTmuxPassthrough(osc52) : osc52,
              );
            },
            clipboardReader: () => {
              const query = "\x1b]52;c;?\x07";
              process.stdout.write(
                (env.TMUX ?? "").length > 0 ? wrapTmuxPassthrough(query) : query,
              );
            },
          });
          if (args.url === null) {
            if (app.settings.restoreSession) {
              session = loadSession(env, home);
            }
            if (session.tabs.length === 0 && app.settings.startPage === "blank") {
              app.handleKeys("o");
            }
          }
          return session;
        },
      },
      {
        label: "Fetch initial page",
        run: async () => {
          if (app === null) {
            throw new Error("App failed to initialize");
          }
          if (args.url !== null) {
            await app.openUrl(args.url);
          } else if (session.tabs.length > 0) {
            await app.restoreSession(session);
          } else if (app.settings.startPage !== "blank") {
            await app.openUrl(app.settings.startPage);
          }
        },
      },
    ],
  });

  if (app === null) {
    writeError("scrynet: failed to initialize\n");
    return 1;
  }
  const initializedApp: App = app;
  try {
    await (deps.runTerminalImpl ?? runTerminal)(initializedApp);
  } finally {
    try {
      applyClearOnExit(initializedApp.settings, env, home);
    } catch {
      // Best effort privacy cleanup on exit.
    }
  }
  return 0;
}

const entry = process.argv[1];
if (entry !== undefined && resolve(entry) === fileURLToPath(import.meta.url)) {
  runCli(process.argv.slice(2))
    .then((code) => {
      process.exitCode = code;
    })
    .catch((error: unknown) => {
      const reason = error instanceof Error ? error.message : String(error);
      process.stderr.write(`scrynet: ${reason}\n`);
      process.exitCode = 1;
    });
}
