import { stringWidth } from "./width.js";

/** Split one pipe-table row into trimmed cell strings. */
export function splitPipeCells(line: string): string[] {
  let inner = line.trim();
  if (inner.startsWith("|")) {
    inner = inner.slice(1);
  }
  if (inner.endsWith("|")) {
    inner = inner.slice(0, -1);
  }
  const cells: string[] = [];
  let current = "";
  for (let index = 0; index < inner.length; index += 1) {
    const char = inner[index] ?? "";
    if (char === "\\" && inner[index + 1] === "|") {
      current += "\\|";
      index += 1;
      continue;
    }
    if (char === "|") {
      cells.push(current.trim());
      current = "";
      continue;
    }
    current += char;
  }
  cells.push(current.trim());
  return cells;
}

/** True when a line looks like an outer-pipe table row. */
export function isPipeTableLine(line: string): boolean {
  const trimmed = line.trim();
  return trimmed.length >= 3 && trimmed.startsWith("|") && trimmed.endsWith("|");
}

/** True for a plain dashed table divider line (no pipes or extra characters). */
export function isTableDividerLine(line: string): boolean {
  const trimmed = line.trim();
  return trimmed.length >= 3 && /^-+$/.test(trimmed);
}

/** True when every cell is a Markdown header separator (`---`, `:---:`, etc.). */
export function isTableSeparatorRow(cells: readonly string[]): boolean {
  if (cells.length === 0) {
    return false;
  }
  return cells.every((cell) => /^:?-{1,}:?$/.test(cell.trim()));
}

function visibleMarkdownWidthAt(text: string, depth: number): number {
  let width = 0;
  let index = 0;
  while (index < text.length) {
    const rest = text.slice(index);
    const image = /^!\[([^\]]*)\]\([^)]*\)/.exec(rest);
    if (image !== null) {
      const alt = image[1] ?? "";
      width += stringWidth(alt.length > 0 ? `[image: ${alt}]` : "[image]");
      index += image[0].length;
      continue;
    }
    const reference = /^\[([^\]]+)\]\[(\d+)\]/.exec(rest);
    if (reference !== null) {
      const label = reference[1] ?? "";
      width += depth < 4 ? visibleMarkdownWidthAt(label, depth + 1) : stringWidth(label);
      index += reference[0].length;
      continue;
    }
    const link = /^\[([^\]]+)\]\([^\s)]+\)/.exec(rest);
    if (link !== null) {
      const label = link[1] ?? "";
      width += depth < 4 ? visibleMarkdownWidthAt(label, depth + 1) : stringWidth(label);
      index += link[0].length;
      continue;
    }
    if (rest.startsWith("`")) {
      const close = rest.indexOf("`", 1);
      if (close > 0) {
        width += stringWidth(rest.slice(1, close));
        index += close + 1;
        continue;
      }
    }
    if (rest.startsWith("**")) {
      index += 2;
      continue;
    }
    if (rest.startsWith("*")) {
      index += 1;
      continue;
    }
    const code = text.codePointAt(index) ?? 0;
    const char = String.fromCodePoint(code);
    width += stringWidth(char);
    index += char.length;
  }
  return width;
}

/** Rendered visible width of a table cell's inline Markdown. */
export function visibleMarkdownWidth(text: string): number {
  return visibleMarkdownWidthAt(text, 0);
}

export interface AlignTableOptions {
  readonly widthOf?: (cell: string) => number;
  readonly dropSeparators?: boolean;
}

export interface AlignedTableLine {
  readonly text: string;
  readonly divider: boolean;
}

function formatAlignedRows(
  rows: readonly (readonly string[])[],
  widthOf: (cell: string) => number,
): string[] {
  if (rows.length === 0) {
    return [];
  }
  const columnCount = rows.reduce((max, row) => Math.max(max, row.length), 0);
  if (columnCount === 0) {
    return [];
  }
  const normalized = rows.map((row) =>
    Array.from({ length: columnCount }, (_, index) => row[index] ?? ""),
  );
  const widths = Array.from({ length: columnCount }, (_, index) =>
    normalized.reduce((max, row) => Math.max(max, widthOf(row[index] ?? "")), 0),
  );
  return normalized.map((row) => {
    const cells = row.map((cell, index) => {
      const pad = Math.max(0, (widths[index] ?? 0) - widthOf(cell));
      return `${cell}${" ".repeat(pad)}`;
    });
    return `| ${cells.join(" | ")} |`;
  });
}

/** Align rows as `| cell | cell |` with per-column widths and one-space padding. */
export function alignPipeTable(
  rows: readonly (readonly string[])[],
  options: AlignTableOptions = {},
): string[] {
  const widthOf = options.widthOf ?? ((cell) => stringWidth(cell));
  const source =
    options.dropSeparators === true ? rows.filter((row) => !isTableSeparatorRow(row)) : rows;
  return formatAlignedRows(source, widthOf);
}

/**
 * Normalize a markdown table block (pipe rows plus optional dashed dividers
 * or pipe separator rows). Divider lengths follow the visible width of the
 * formatted header row.
 */
export function alignTableBlock(
  lines: readonly string[],
  options: AlignTableOptions = {},
): AlignedTableLine[] {
  const widthOf = options.widthOf ?? ((cell) => stringWidth(cell));
  const entries: Array<
    { readonly kind: "row"; readonly cells: readonly string[] } | { readonly kind: "divider" }
  > = [];
  for (const line of lines) {
    if (isTableDividerLine(line)) {
      entries.push({ kind: "divider" });
      continue;
    }
    if (!isPipeTableLine(line)) {
      continue;
    }
    const cells = splitPipeCells(line);
    if (isTableSeparatorRow(cells)) {
      entries.push({ kind: "divider" });
      continue;
    }
    entries.push({ kind: "row", cells });
  }
  const dataRows = entries
    .filter(
      (entry): entry is { readonly kind: "row"; readonly cells: readonly string[] } =>
        entry.kind === "row",
    )
    .map((entry) => entry.cells);
  const formatted = formatAlignedRows(dataRows, widthOf);
  if (formatted.length === 0) {
    return [];
  }
  const output: AlignedTableLine[] = [];
  let rowIndex = 0;
  for (const entry of entries) {
    if (entry.kind === "row") {
      const text = formatted[rowIndex] ?? "";
      rowIndex += 1;
      if (text.length > 0) {
        output.push({ text, divider: false });
      }
      continue;
    }
    const previous = output[output.length - 1];
    if (previous === undefined || previous.divider) {
      continue;
    }
    output.push({
      text: "-".repeat(visibleMarkdownWidth(previous.text)),
      divider: true,
    });
  }
  return output;
}
