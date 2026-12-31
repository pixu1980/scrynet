type BlockKind = "code" | "table" | "list" | "links" | "other";

interface Block {
  readonly kind: BlockKind;
  readonly lines: readonly string[];
}

interface AuthorOccurrence {
  readonly name: string;
  readonly markup: string;
  role: string;
  count: number;
}

interface AuthorRecord {
  readonly key: string;
  readonly markup: string;
  role: string;
  count: number;
}

interface AuthorListEntry {
  readonly kind: "authorList";
  readonly records: AuthorRecord[];
}

interface AuthorEntry {
  readonly kind: "author";
  readonly record: AuthorRecord;
}

interface BlockEntry {
  readonly kind: "block";
  readonly block: Block;
}

type Entry = AuthorEntry | AuthorListEntry | BlockEntry;

interface InlineToken {
  readonly kind: "link" | "plain";
  readonly text: string;
  readonly raw: string;
}

const FENCE = /^\s*```/;
const BULLET_LIST_ITEM = /^\s*(?:[-*+] |\d+\. |• )/;
const LINK_DEF = /^\s*\[\d+\]\s+\S+$/;
const LINKS_HEADING = /^##\s+Links\s*$/;
const TABLE_ROW = /^\s*\|.*\|\s*$/;
const DIVIDER = /^\s*-{3,}\s*$/;
const CTA_RE = /^leggi articolo$/i;
const COUNTER_RE = /^\((\d+)\)$/;
const AUTHOR_TEXT_RE = /^(?:•\s*)?di\s+(.+)$/i;
const IMAGE_RE = /^!\[([^\]]*)\]\(([^)]+)\)$/;

function lineKind(line: string, current: Block | null): BlockKind {
  const trimmed = line.trim();
  if (TABLE_ROW.test(line) || (current?.kind === "table" && DIVIDER.test(trimmed))) {
    return "table";
  }
  if (BULLET_LIST_ITEM.test(line)) {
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

function tokenizeInline(line: string): InlineToken[] {
  const tokens: InlineToken[] = [];
  const pattern = /\[([^\]]+)\]\[(\d+)\]|\[([^\]]+)\]\(([^)]*)\)/g;
  let last = 0;
  let match = pattern.exec(line);
  while (match !== null) {
    if (match.index > last) {
      tokens.push({
        kind: "plain",
        text: line.slice(last, match.index),
        raw: line.slice(last, match.index),
      });
    }
    tokens.push({
      kind: "link",
      text: match[1] ?? match[3] ?? "",
      raw: match[0],
    });
    last = match.index + match[0].length;
    match = pattern.exec(line);
  }
  if (last < line.length) {
    const rest = line.slice(last);
    tokens.push({ kind: "plain", text: rest, raw: rest });
  }
  return tokens;
}

function stripLinkMarkup(line: string): string {
  return line.replace(/\[([^\]]+)\]\[(\d+)\]/g, "$1").replace(/\[([^\]]+)\]\(([^)]*)\)/g, "$1");
}

function normalizeAuthorKey(name: string): string {
  return name.toLowerCase().replace(/\s+/g, " ").trim();
}

function parsePlainAuthorLine(raw: string): AuthorOccurrence[] | null {
  const line = raw.trim().replace(/^(?:[-*+•]|\d+\.)\s+/, "");
  if (line.length === 0 || line.includes("[")) {
    return null;
  }
  const match = /^di\s+(.+?)(?:\s*\((\d+)\))?$/i.exec(line);
  if (match === null || match[1] === undefined) {
    return null;
  }
  const name = match[1].trim();
  if (name.length === 0) {
    return null;
  }
  const count = match[2] === undefined ? 0 : Number(match[2]);
  return [{ name, markup: `di ${name}`, role: "", count }];
}

function parseAuthorLine(raw: string): AuthorOccurrence[] | null {
  const line = raw.trim();
  if (line.length === 0) {
    return null;
  }
  if (!line.includes("[")) {
    return parsePlainAuthorLine(line);
  }
  const tokens = tokenizeInline(line);
  const occurrences: AuthorOccurrence[] = [];
  let current: AuthorOccurrence | null = null;
  let pendingCount: number | null = null;
  const addCounter = (value: number): void => {
    if (current !== null && current.count === 0) {
      current.count = value;
    } else {
      pendingCount = value;
    }
  };
  for (const token of tokens) {
    if (token.kind === "link") {
      const text = token.text.replace(/\s+/g, " ").trim();
      if (CTA_RE.test(text)) {
        continue;
      }
      const counter = COUNTER_RE.exec(text);
      if (counter !== null) {
        addCounter(Number(counter[1]));
        continue;
      }
      const author = AUTHOR_TEXT_RE.exec(text);
      if (author !== null && author[1] !== undefined) {
        const name = author[1].trim();
        if (name.length === 0) {
          return null;
        }
        current = {
          name,
          markup: token.raw.trim(),
          role: "",
          count: pendingCount ?? 0,
        };
        pendingCount = null;
        occurrences.push(current);
        continue;
      }
      return null;
    }
    let plain = token.text;
    if (/leggi articolo/i.test(plain)) {
      plain = plain.replace(/leggi articolo/gi, "");
    }
    plain = plain.replace(/\((\d+)\)/g, (_match, value: string) => {
      addCounter(Number(value));
      return " ";
    });
    if (!/^[\s·|—–,;-]*$/.test(plain)) {
      if (current === null || current.role.length > 0) {
        return null;
      }
      const roleMatch = /^\s*[—–-]\s+(.+?)\s*$/.exec(plain);
      if (roleMatch === null || roleMatch[1] === undefined) {
        return null;
      }
      const roleText = roleMatch[1].trim();
      if (roleText.length === 0 || roleText.length > 90 || /[.!?]$/.test(roleText)) {
        return null;
      }
      current.role = roleText;
    }
  }
  if (occurrences.length === 0) {
    return null;
  }
  if (pendingCount !== null) {
    const last = occurrences[occurrences.length - 1];
    if (last !== undefined && last.count === 0) {
      last.count = pendingCount;
    }
  }
  return occurrences;
}

function parseAuthorBlock(block: Block): AuthorOccurrence[] | null {
  if (block.kind !== "other" || block.lines.length === 0) {
    return null;
  }
  const out: AuthorOccurrence[] = [];
  for (const line of block.lines) {
    const parsed = parseAuthorLine(line);
    if (parsed === null) {
      return null;
    }
    out.push(...parsed);
  }
  return out.length > 0 ? out : null;
}

function parseAuthorListBlock(block: Block): AuthorOccurrence[] | null {
  if (block.kind !== "list" || block.lines.length === 0) {
    return null;
  }
  const out: AuthorOccurrence[] = [];
  for (const line of block.lines) {
    const match = /^\s*(?:[-*+]|\d+\.|•)\s+(.*)$/.exec(line);
    if (match === null || match[1] === undefined) {
      return null;
    }
    const parsed = parseAuthorLine(match[1]);
    if (parsed === null) {
      return null;
    }
    out.push(...parsed);
  }
  return out.length > 0 ? out : null;
}

function parseCounterBlock(block: Block): number[] | null {
  if (block.kind !== "other") {
    return null;
  }
  const text = stripLinkMarkup(block.lines.join(" ")).trim();
  const matches = text.match(/\(\d+\)/g);
  if (matches === null) {
    return null;
  }
  const remainder = text.replace(/\(\d+\)/g, "").replace(/[\s·|,;-]+/g, "");
  if (remainder.length > 0) {
    return null;
  }
  return matches.map((entry) => Number(entry.slice(1, -1)));
}

function isCtaBlock(block: Block): boolean {
  if (block.kind !== "other") {
    return false;
  }
  return CTA_RE.test(stripLinkMarkup(block.lines.join(" ")).trim());
}

function isAvatarBlock(block: Block, authors: readonly AuthorOccurrence[] | null): boolean {
  if (block.kind !== "other" || block.lines.length !== 1) {
    return false;
  }
  const match = IMAGE_RE.exec((block.lines[0] ?? "").trim());
  if (match === null) {
    return false;
  }
  if (authors === null) {
    return false;
  }
  const alt = (match[1] ?? "").trim();
  const url = match[2] ?? "";
  if (alt.length === 0) {
    return false;
  }
  const key = normalizeAuthorKey(alt);
  if (authors.some((occurrence) => normalizeAuthorKey(occurrence.name) === key)) {
    return true;
  }
  return /\/autori?\//i.test(url) || /author/i.test(url);
}

function isRoleBlock(block: Block): boolean {
  if (block.kind !== "other" || block.lines.length !== 1) {
    return false;
  }
  const line = (block.lines[0] ?? "").trim();
  if (line.length === 0 || line.length > 90) {
    return false;
  }
  if (/^(#{1,6}(?:\s|$)|[-*+]\s|\d+\.\s|>|\||```|!\[)/.test(line)) {
    return false;
  }
  if (/[[\]]|https?:\/\//.test(line)) {
    return false;
  }
  if (/[.!?]$/.test(line)) {
    return false;
  }
  const words = line.split(/\s+/).filter((word) => word.length > 0);
  return words.length > 0 && words.length <= 12;
}

function stripInlineNoise(line: string): string {
  let out = line
    .replace(/\[Leggi articolo\]\[\d+\]/gi, "")
    .replace(/\[Leggi articolo\]\([^)]*\)/gi, "")
    .replace(/\bLeggi articolo\b/gi, "");
  out = out.replace(/\[([^\]]+)\]\[(\d+)\]/g, (match, text: string) => {
    const value = text.trim();
    if (/^di\s+/i.test(value) || COUNTER_RE.test(value) || CTA_RE.test(value)) {
      return "";
    }
    return match;
  });
  out = out.replace(/\[([^\]]+)\]\(([^)]*)\)/g, (match, text: string) => {
    const value = text.trim();
    if (/^di\s+/i.test(value) || COUNTER_RE.test(value) || CTA_RE.test(value)) {
      return "";
    }
    return match;
  });
  return out.replace(/[ \t]+/g, " ").trim();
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
  const seen = new Set<string>();
  return result.filter((block) => {
    if (block.kind !== "other") {
      return true;
    }
    const key = block.lines.join("\n");
    if (seen.has(key)) {
      return false;
    }
    seen.add(key);
    return true;
  });
}

function formatAuthor(record: AuthorRecord): string {
  let text = record.markup.trim();
  if (record.role.length > 0) {
    text += ` — ${record.role}`;
  }
  if (record.count > 0) {
    text += ` (${record.count})`;
  }
  return text;
}

function collapseAuthors(blocks: readonly Block[]): Block[] {
  const registry = new Map<string, AuthorRecord>();
  const entries: Entry[] = [];
  let firstListEntry: AuthorListEntry | null = null;
  const authorParses = blocks.map((block) => parseAuthorBlock(block));
  const listParses = blocks.map((block) => parseAuthorListBlock(block));
  const counterParses = blocks.map((block) => parseCounterBlock(block));

  const register = (occurrence: AuthorOccurrence): { record: AuthorRecord; isNew: boolean } => {
    const key = normalizeAuthorKey(occurrence.name);
    const existing = registry.get(key);
    if (existing !== undefined) {
      if (existing.role.length === 0 && occurrence.role.length > 0) {
        existing.role = occurrence.role;
      }
      if (existing.count <= 0 && occurrence.count > 0) {
        existing.count = occurrence.count;
      }
      return { record: existing, isNew: false };
    }
    const record: AuthorRecord = {
      key,
      markup: occurrence.markup,
      role: occurrence.role,
      count: occurrence.count,
    };
    registry.set(key, record);
    return { record, isNew: true };
  };

  let index = 0;
  while (index < blocks.length) {
    const block = blocks[index];
    if (block === undefined) {
      index += 1;
      continue;
    }
    if (isCtaBlock(block) || counterParses[index] !== null) {
      index += 1;
      continue;
    }
    const listOccurrences = listParses[index];
    if (listOccurrences !== null && listOccurrences !== undefined) {
      if (firstListEntry === null) {
        firstListEntry = { kind: "authorList", records: [] };
        entries.push(firstListEntry);
      }
      for (const occurrence of listOccurrences) {
        const { record, isNew } = register(occurrence);
        if (isNew) {
          firstListEntry.records.push(record);
        }
      }
      index += 1;
      continue;
    }
    const occurrences = authorParses[index];
    if (occurrences !== null && occurrences !== undefined) {
      let next = index + 1;
      let role = "";
      const roleCandidate = blocks[next];
      const afterRole = blocks[next + 1];
      if (
        roleCandidate !== undefined &&
        isRoleBlock(roleCandidate) &&
        afterRole !== undefined &&
        parseCounterBlock(afterRole) !== null
      ) {
        role = (roleCandidate.lines[0] ?? "").trim();
        next += 1;
      }
      let extraCount = 0;
      while (next < blocks.length) {
        const counterBlock = blocks[next];
        if (counterBlock === undefined) {
          break;
        }
        const counters = parseCounterBlock(counterBlock);
        if (counters === null) {
          break;
        }
        const meaningful = counters.find((value) => value > 0);
        if (extraCount <= 0 && meaningful !== undefined) {
          extraCount = meaningful;
        }
        next += 1;
      }
      const copied = occurrences.map((occurrence) => ({ ...occurrence }));
      const last = copied[copied.length - 1];
      if (last !== undefined) {
        if (role.length > 0 && last.role.length === 0) {
          last.role = role;
        }
        if (last.count === 0 && extraCount > 0) {
          last.count = extraCount;
        }
      }
      for (const occurrence of copied) {
        const { record, isNew } = register(occurrence);
        if (isNew) {
          entries.push({ kind: "author", record });
        }
      }
      index = next;
      continue;
    }
    if (isAvatarBlock(block, authorParses[index + 1] ?? null)) {
      index += 1;
      continue;
    }
    if (block.kind === "other") {
      const cleanedLines = block.lines
        .map((line) => stripInlineNoise(line))
        .filter((line) => line.length > 0);
      if (cleanedLines.length > 0) {
        entries.push({ kind: "block", block: { kind: "other", lines: cleanedLines } });
      }
    } else {
      entries.push({ kind: "block", block });
    }
    index += 1;
  }

  const out: Block[] = [];
  for (const entry of entries) {
    if (entry.kind === "author") {
      out.push({ kind: "other", lines: [formatAuthor(entry.record)] });
    } else if (entry.kind === "authorList") {
      if (entry.records.length > 0) {
        out.push({
          kind: "list",
          lines: entry.records.map((record) => `- ${formatAuthor(record)}`),
        });
      }
    } else {
      out.push(entry.block);
    }
  }
  return out;
}

function isCardTitle(block: Block): string | null {
  if (block.kind !== "other" || block.lines.length !== 1) {
    return null;
  }
  const raw = (block.lines[0] ?? "").trim();
  const heading = /^#{1,6}\s+(.+)$/.exec(raw);
  if (heading === null || heading[1] === undefined) {
    return null;
  }
  const line = heading[1].trim();
  if (!line.includes("[") || isLabelOnly({ kind: "other", lines: [line] })) {
    return null;
  }
  const tokens = tokenizeInline(line);
  if (tokens.length === 0) {
    return null;
  }
  let hasLink = false;
  let textOutside = "";
  for (const token of tokens) {
    if (token.kind === "link") {
      const text = token.text.trim();
      if (AUTHOR_TEXT_RE.test(text) || COUNTER_RE.test(text) || CTA_RE.test(text)) {
        return null;
      }
      hasLink = true;
    } else {
      textOutside += token.text;
    }
  }
  if (!hasLink || textOutside.replace(/[\s·|—–,;-]/g, "").length > 0) {
    return null;
  }
  return line;
}

function isExcerptBlock(block: Block): boolean {
  if (block.kind !== "other" || block.lines.length !== 1) {
    return false;
  }
  const line = (block.lines[0] ?? "").trim();
  if (line.length === 0 || line.length < 20) {
    return false;
  }
  if (/^(#{1,6}\s|[-*+]\s|\d+\.\s|>|\||```|!\[)/.test(line)) {
    return false;
  }
  if (isLabelOnly(block) || parseAuthorBlock(block) !== null || isRoleBlock(block)) {
    return false;
  }
  return true;
}

function compactCardLists(blocks: readonly Block[]): Block[] {
  const out: Block[] = [];
  let cards: string[] = [];
  const flushCards = (): void => {
    if (cards.length > 0) {
      out.push({ kind: "list", lines: [...cards] });
      cards = [];
    }
  };
  let index = 0;
  while (index < blocks.length) {
    const block = blocks[index];
    if (block === undefined) {
      index += 1;
      continue;
    }
    const title = isCardTitle(block);
    if (title === null) {
      flushCards();
      out.push(block);
      index += 1;
      continue;
    }
    const excerptBlock = blocks[index + 1];
    let excerpt = "";
    let consumed = 1;
    if (excerptBlock !== undefined && isExcerptBlock(excerptBlock)) {
      excerpt = (excerptBlock.lines[0] ?? "").trim();
      consumed = 2;
    }
    const titleText = stripLinkMarkup(title).trim();
    const usefulExcerpt =
      excerpt.length > 0 && excerpt !== titleText && !excerpt.startsWith("Leggi ");
    cards.push(`- ${title.replace(/^#{1,6}\s+/, "")}${usefulExcerpt ? ` — ${excerpt}` : ""}`);
    index += consumed;
  }
  flushCards();
  return out;
}

/**
 * Reusable markdown/content normalization pass:
 * 1. cleanup: normalize line endings, whitespace and blank runs; remove CTA
 *    links, counters, repeated author bylines/bio blocks and repeated author
 *    lists; drop label-only card noise/eyebrows and repeated boilerplate badges;
 * 2. dedupe: collapse consecutive and globally repeated blocks/sections while
 *    keeping lists, table rows, code blocks, link definitions and distinct
 *    links/cards; compact card lists per section.
 * The pass is idempotent.
 */
export function normalizeMarkdown(markdown: string): string {
  const parsed = parseBlocks(markdown);
  const cleaned = parsed.map(cleanBlock).filter((block): block is Block => block !== null);
  const withAuthors = collapseAuthors(cleaned);
  const withoutLabels = removeNoisyLabels(withAuthors);
  const deduped = dedupeOtherBlocks(withoutLabels);
  const compacted = compactCardLists(deduped);
  return compacted
    .map((block) => block.lines.join("\n"))
    .join("\n\n")
    .trim();
}
