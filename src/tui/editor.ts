import { spawn } from "node:child_process";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export type ExternalTextMode = "editor" | "pager";

export interface ExternalTextDeps {
  readonly env?: NodeJS.ProcessEnv;
  readonly runner?: (
    command: string,
    args: readonly string[],
    input?: string,
  ) => void | Promise<void>;
  readonly now?: () => number;
}

function commandFor(mode: ExternalTextMode, env: NodeJS.ProcessEnv): string {
  if (mode === "editor") {
    const editor = env.VISUAL ?? env.EDITOR;
    return editor !== undefined && editor.trim().length > 0 ? editor.trim() : "vi";
  }
  const pager = env.PAGER;
  return pager !== undefined && pager.trim().length > 0 ? pager.trim() : "less";
}

function defaultRunner(command: string, args: readonly string[], input?: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, [...args], {
      shell: false,
      stdio: ["pipe", "inherit", "inherit"],
    });
    child.once("error", (error) => reject(error));
    child.once("spawn", () => resolve());
    if (input !== undefined) {
      child.stdin.end(input);
    } else {
      child.stdin.end();
    }
  });
}

function slug(title: string): string {
  return (
    title
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "") || "page"
  );
}

/** Open markdown text in the user's editor or pager without shell interpolation. */
export async function openTextExternal(
  markdown: string,
  title: string,
  mode: ExternalTextMode,
  deps: ExternalTextDeps = {},
): Promise<string> {
  const env = deps.env ?? process.env;
  const runner = deps.runner ?? defaultRunner;
  const command = commandFor(mode, env);
  if (mode === "pager") {
    await runner(command, [], markdown);
    return command;
  }
  const dir = mkdtempSync(join(tmpdir(), "scrynet-edit-"));
  const file = join(dir, `${slug(title)}.md`);
  writeFileSync(file, markdown, { mode: 0o600 });
  try {
    chmodSync(file, 0o600);
  } catch {
    // Best effort.
  }
  try {
    await runner(command, [file]);
  } finally {
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {
      // Best effort cleanup.
    }
  }
  return command;
}
