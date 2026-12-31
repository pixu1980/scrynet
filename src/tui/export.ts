import { chmodSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type ExportFormat, renderExport } from "../export/formats.js";

export function exportExtension(format: ExportFormat): string {
  return format === "html" ? "html" : format === "epub" ? "epub" : "md";
}

export function defaultWriteExport(
  markdown: string,
  title: string,
  format: ExportFormat = "md",
  url = "",
): string {
  const slug =
    title
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "") || "page";
  const file = join(process.cwd(), `${slug}.${exportExtension(format)}`);
  const content = renderExport(format, markdown, title, url);
  writeFileSync(file, content, { mode: 0o600 });
  try {
    chmodSync(file, 0o600);
  } catch {
    // Best effort.
  }
  return file;
}
