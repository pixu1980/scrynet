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
      width += Array.from(alt.length > 0 ? `[image: ${alt}]` : "[image]").length;
      index += image[0].length;
      continue;
    }
    const reference = /^\[([^\]]+)\]\[(\d+)\]/.exec(rest);
    if (reference !== null) {
      const label = reference[1] ?? "";
      width += depth < 4 ? visibleMarkdownWidthAt(label, depth + 1) : Array.from(label).length;
      index += reference[0].length;
      continue;
    }
    const link = /^\[([^\]]+)\]\([^\s)]+\)/.exec(rest);
    if (link !== null) {
      const label = link[1] ?? "";
      width += depth < 4 ? visibleMarkdownWidthAt(label, depth + 1) : Array.from(label).length;
      index += link[0].length;
      continue;
    }
    if (rest.startsWith("`")) {
      const close = rest.indexOf("`", 1);
      if (close > 0) {
        width += Array.from(rest.slice(1, close)).length;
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
    width += 1;
    index += code > 0xffff ? 2 : 1;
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

/** Align rows as `| cell | cell |` with per-column widths and one-space padding. */
export function alignPipeTable(
  rows: readonly (readonly string[])[],
  options: AlignTableOptions = {},
): string[] {
  const widthOf = options.widthOf ?? ((cell) => cell.length);
  const source =
    options.dropSeparators === true ? rows.filter((row) => !isTableSeparatorRow(row)) : rows;
  if (source.length === 0) {
    return [];
  }
  const columnCount = source.reduce((max, row) => Math.max(max, row.length), 0);
  if (columnCount === 0) {
    return [];
  }
  const normalized = source.map((row) =>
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
