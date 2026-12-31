#!/usr/bin/env node
import { homedir } from "node:os";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { loadConfig, type ScrynetConfig } from "./config/config.js";
import { type LoadedPage, loadPage } from "./fetch/pipeline.js";
import { detectImageProtocol, wrapTmuxPassthrough } from "./render/images.js";
import { articleToMarkdown } from "./render/markdown.js";
import {
  applyClearOnExit,
  effectiveConfig,
  loadSession,
  loadSettings,
  type SessionState,
} from "./state/state.js";
import { App } from "./tui/app.js";
import { runStartupSplash, type StartupOutput } from "./tui/startup.js";
import { runTerminal, terminalSize } from "./tui/terminal.js";
import { VERSION } from "./version.js";

export interface CliArgs {
  readonly help: boolean;
  readonly version: boolean;
  readonly exportUrl: string | null;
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
  --export <url>   print the cleaned markdown to stdout and exit
  --version, -v    print the version
  --help, -h       show this help

TUI keys:
  o open · / search (n/N next) · j/k d/u g/G scroll · b/f back/forward
  m bookmark · v bookmarks · t new tab · w close tab · ]/[ switch tab
  s settings · E export markdown · 1-9 follow link · ? help · q quit
`;

/** Parse process arguments; throws on unknown or incomplete options. */
export function parseCliArgs(argv: readonly string[]): CliArgs {
  let help = false;
  let version = false;
  let exportUrl: string | null = null;
  let url: string | null = null;
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index] ?? "";
    if (arg === "--help" || arg === "-h") {
      help = true;
    } else if (arg === "--version" || arg === "-v") {
      version = true;
    } else if (arg === "--export") {
      const value = argv[index + 1];
      if (value === undefined || value.startsWith("-")) {
        throw new Error("Missing URL after --export");
      }
      exportUrl = value;
      index += 1;
    } else if (arg.startsWith("--export=")) {
      const value = arg.slice("--export=".length);
      if (value.length === 0) {
        throw new Error("Missing URL after --export");
      }
      exportUrl = value;
    } else if (arg.startsWith("-")) {
      throw new Error(`Unknown option: ${arg}`);
    } else if (url === null) {
      url = arg;
    } else {
      throw new Error(`Unexpected argument: ${arg}`);
    }
  }
  return { help, version, exportUrl, url };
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

  if (args.exportUrl !== null) {
    try {
      const config = loadConfig(env, home);
      const settings = loadSettings(env, home, config);
      const page = await loadPageImpl(args.exportUrl, effectiveConfig(config, settings));
      if (page.warning !== undefined) {
        writeError(`scrynet: warning: ${page.warning}\n`);
      }
      write(`${articleToMarkdown(page.article)}\n`);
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
