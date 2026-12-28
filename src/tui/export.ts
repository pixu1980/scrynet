import { chmodSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export function defaultWriteExport(markdown: string, title: string): string {
  const slug =
    title
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "") || "page";
  const file = join(process.cwd(), `${slug}.md`);
  writeFileSync(file, markdown, { mode: 0o600 });
  try {
    chmodSync(file, 0o600);
  } catch {
    // Best effort.
  }
  return file;
}

/** Terminal browser state machine: tabs, history, search, bookmarks, rendering. */
