type BlockKind = "code" | "table" | "list" | "links" | "other";

interface Block {
  readonly kind: BlockKind;
  readonly lines: readonly string[];
}

const FENCE = /^\s*```/;
const LIST_ITEM = /^\s*(?:[-*+] |\d+\. )/;
const LINK_DEF = /^\s*\[\d+\]\s+\S+$/;
const LINKS_HEADING = /^##\s+Links\s*$/;
const TABLE_ROW = /^\s*\|.*\|\s*$/;
const DIVIDER = /^\s*-{3,}\s*$/;

function lineKind(line: string, current: Block | null): BlockKind {
  const trimmed = line.trim();
  if (TABLE_ROW.test(line) || (current?.kind === "table" && DIVIDER.test(trimmed))) {
    return "table";
  }
  if (LIST_ITEM.test(line)) {
    return "list";
  }
  if (current?.kind === "list" && /^\s/.test(line) && !TABLE_ROW.test(line)) {
    return "list";
  }
  if (LINKS_HEADING.test(trimmed) || LINK_DEF.test(line)) {
    return "links";
  }
  return "other";
}

function parseBlocks(markdown: string): Block[] {
  const lines = markdown.replace(/\r\n?/g, "\n").split("\n");
  const blocks: Block[] = [];
  let current: { kind: BlockKind; lines: string[] } | null = null;
  let inCode = false;
  const flush = (): void => {
    if (current !== null && current.lines.length > 0) {
      blocks.push({ kind: current.kind, lines: current.lines });
    }
    current = null;
  };
  for (const line of lines) {
    if (inCode && current !== null) {
      current.lines.push(line);
      if (FENCE.test(line)) {
        inCode = false;
        flush();
      }
      continue;
    }
    if (line.trim().length === 0) {
      flush();
      continue;
    }
    if (FENCE.test(line)) {
      flush();
      current = { kind: "code", lines: [line] };
      inCode = true;
      continue;
    }
    const kind = lineKind(line, current);
    if (current === null || current.kind !== kind || current.kind === "code") {
      flush();
      current = { kind, lines: [] };
    }
    current.lines.push(line);
  }
  flush();
  return blocks;
}

function cleanBlock(block: Block): Block | null {
  if (block.kind === "code") {
    return block;
  }
  if (block.kind === "table" || block.kind === "list" || block.kind === "links") {
    const lines = block.lines.map((line) => line.replace(/[ \t]+$/, ""));
    return lines.some((line) => line.trim().length > 0) ? { kind: block.kind, lines } : null;
  }
  const lines: string[] = [];
  for (const raw of block.lines) {
    const line = raw.replace(/[ \t]+/g, " ").trim();
    if (line.length === 0) {
      continue;
    }
    if (lines[lines.length - 1] === line) {
      continue;
    }
    lines.push(line);
  }
  return lines.length > 0 ? { kind: "other", lines } : null;
}

function isLabelOnly(block: Block): boolean {
  if (block.kind !== "other" || block.lines.length !== 1) {
    return false;
  }
  const line = block.lines[0] ?? "";
  if (line.length === 0 || line.length > 40) {
    return false;
  }
  if (/^(#{1,6}(?:\s|$)|[-*+]\s|\d+\.\s|>|\||```)/.test(line)) {
    return false;
  }
  if (/[[\]`*_~]|https?:\/\//.test(line)) {
    return false;
  }
  if (/[.!?;:]/.test(line)) {
    return false;
  }
  const words = line.split(/\s+/).filter((word) => word.length > 0);
  return words.length > 0 && words.length <= 6;
}

function blocksEqual(a: Block, b: Block): boolean {
  if (a.kind !== b.kind || a.lines.length !== b.lines.length) {
    return false;
  }
  return a.lines.every((line, index) => line === b.lines[index]);
}

function removeNoisyLabels(blocks: readonly Block[]): Block[] {
  const counts = new Map<string, number>();
  for (const block of blocks) {
    if (!isLabelOnly(block)) {
      continue;
    }
    const key = block.lines[0] ?? "";
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  const noisy = new Set<string>();
  for (const [text, count] of counts) {
    if (count >= 3) {
      noisy.add(text);
    }
  }
  for (let index = 0; index < blocks.length; index += 1) {
    const block = blocks[index];
    if (block === undefined || !isLabelOnly(block)) {
      continue;
    }
    const text = block.lines[0] ?? "";
    let run = 1;
    let next = index + 1;
    while (next < blocks.length) {
      const candidate = blocks[next];
      if (candidate === undefined || !isLabelOnly(candidate) || candidate.lines[0] !== text) {
        break;
      }
      run += 1;
      next += 1;
    }
    if (run >= 3) {
      noisy.add(text);
    }
    index = next - 1;
  }
  return blocks.filter((block) => {
    if (!isLabelOnly(block)) {
      return true;
    }
    return !noisy.has(block.lines[0] ?? "");
  });
}

function dedupeOtherBlocks(blocks: readonly Block[]): Block[] {
  const result = [...blocks];
  let changed = true;
  while (changed) {
    changed = false;
    for (let index = 0; index < result.length; index += 1) {
      const maxPeriod = Math.floor((result.length - index) / 2);
      let collapsed = false;
      for (let period = maxPeriod; period >= 1; period -= 1) {
        let equal = true;
        for (let offset = 0; offset < period; offset += 1) {
          const first = result[index + offset];
          const second = result[index + period + offset];
          if (
            first === undefined ||
            second === undefined ||
            first.kind !== "other" ||
            second.kind !== "other" ||
            !blocksEqual(first, second)
          ) {
            equal = false;
            break;
          }
        }
        if (equal) {
          result.splice(index + period, period);
          changed = true;
          collapsed = true;
          break;
        }
      }
      if (collapsed) {
        break;
      }
    }
  }
  return result;
}

/**
 * Reusable markdown/content normalization pass:
 * 1. cleanup: normalize line endings, whitespace and blank runs; drop
 *    label-only card noise/eyebrows and repeated boilerplate badges;
 * 2. dedupe: collapse consecutive repeated blocks/sections while keeping
 *    lists, table rows, code blocks, link definitions and distinct links.
 * The pass is idempotent.
 */
export function normalizeMarkdown(markdown: string): string {
  const parsed = parseBlocks(markdown);
  const cleaned = parsed.map(cleanBlock).filter((block): block is Block => block !== null);
  const withoutLabels = removeNoisyLabels(cleaned);
  const deduped = dedupeOtherBlocks(withoutLabels);
  return deduped
    .map((block) => block.lines.join("\n"))
    .join("\n\n")
    .trim();
}
