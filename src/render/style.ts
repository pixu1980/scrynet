import type { PageLink } from "../extract/readability.js";
import type { DocStyle } from "./document.js";

export interface SearchHighlight {
  readonly query: string;
  readonly active: boolean;
}

export interface SelectionRange {
  readonly start: number;
  readonly end: number;
}

export interface StyleOptions {
  readonly style: DocStyle;
  readonly links: readonly PageLink[];
  readonly search?: SearchHighlight;
  readonly selection?: SelectionRange;
  readonly focusedLink?: number | null;
}

export interface LinkHit {
  readonly start: number;
  readonly end: number;
  readonly url: string;
  readonly index: number | null;
}

export interface StyledLine {
  readonly text: string;
  readonly hits: readonly LinkHit[];
}

interface Token {
  readonly text: string;
  readonly open: string;
  readonly close: string;
  readonly href: string | null;
  readonly linkIndex: number | null;
}

interface DraftHit {
  start: number;
  end: number;
  url: string;
  index: number | null;
}

const BASE_SGR: Record<Exclude<DocStyle, "heading">, string> = {
  text: "",
  code: "\x1b[2m",
  quote: "\x1b[3;2m",
  list: "",
  image: "\x1b[2;4m",
  rule: "\x1b[2m",
  links: "\x1b[2m",
};

const LINK_OPEN = "\x1b[4m";
const LINK_CLOSE = "\x1b[24m";
const REF_OPEN = "\x1b[2m";
const REF_CLOSE = "\x1b[22m";
const OSC8_CLOSE = "\x1b]8;;\x1b\\";

function stripControl(value: string): string {
  let out = "";
  for (const char of value) {
    const code = char.codePointAt(0) ?? 0;
    if (code >= 0x20 && code !== 0x7f) {
      out += char;
    }
  }
  return out;
}

function safeUrl(raw: string): string | null {
  const value = stripControl(raw).trim();
  if (!/^https?:\/\//i.test(value)) {
    return null;
  }
  return value.replace(/ /g, "%20");
}

interface Prepared {
  readonly base: string;
  readonly prefix: Token | null;
  readonly body: string;
}

function token(
  text: string,
  open: string,
  close: string,
  href: string | null,
  linkIndex: number | null,
): Token {
  return { text, open, close, href, linkIndex };
}

function prepare(text: string, style: DocStyle): Prepared {
  if (style === "heading") {
    const match = /^\s*(#{1,6})\s+/.exec(text);
    const level = match?.[1]?.length ?? 2;
    const body = match === null ? text : text.slice(match[0].length);
    const base = level <= 1 ? "\x1b[1;4m" : level === 2 ? "\x1b[1m" : "\x1b[1;2m";
    return { base, prefix: null, body };
  }
  if (style === "quote") {
    const match = /^(\s*)>\s?/.exec(text);
    const indent = match?.[1] ?? "";
    return {
      base: BASE_SGR.quote,
      prefix: token(`${indent}│ `, "", "", null, null),
      body: match === null ? text : text.slice(match[0].length),
    };
  }
  if (style === "list") {
    const bullet = /^(\s*)[-*+]\s/.exec(text);
    if (bullet !== null) {
      const indent = bullet[1] ?? "";
      return {
        base: "",
        prefix: token(`${indent}• `, REF_OPEN, REF_CLOSE, null, null),
        body: text.slice(bullet[0].length),
      };
    }
    const ordered = /^(\s*)(\d+\.)\s+/.exec(text);
    if (ordered !== null) {
      return {
        base: "",
        prefix: token(`${ordered[1] ?? ""}${ordered[2]} `, REF_OPEN, REF_CLOSE, null, null),
        body: text.slice(ordered[0].length),
      };
    }
    return { base: "", prefix: null, body: text };
  }
  if (style === "rule") {
    return { base: BASE_SGR.rule, prefix: null, body: text.replace(/^-{3,}$/, "───") };
  }
  return { base: BASE_SGR[style], prefix: null, body: text };
}

function emphasisSgr(strong: boolean, em: boolean): { open: string; close: string } {
  const open = `${strong ? "\x1b[1m" : ""}${em ? "\x1b[3m" : ""}`;
  const close = `${em ? "\x1b[23m" : ""}${strong ? "\x1b[22m" : ""}`;
  return { open, close };
}

function starRunLengths(text: string): number[] {
  const runs: number[] = [];
  let index = 0;
  while (index < text.length) {
    if (text[index] === "*") {
      let run = 0;
      while (text[index + run] === "*") {
        run += 1;
      }
      runs.push(run);
      index += run;
      continue;
    }
    index += 1;
  }
  return runs;
}

function hasStarRunLength(text: string, length: number): boolean {
  return starRunLengths(text).includes(length);
}

function hasStarRunAtLeast(text: string, length: number): boolean {
  return starRunLengths(text).some((run) => run >= length);
}

interface StarResult {
  readonly strong: boolean;
  readonly em: boolean;
  readonly consumed: number;
  readonly literal: string;
}

/**
 * Consume a star run: closers first (a 3-run while strong closes strong and
 * opens em, symmetric while em), then openers only when a matching closer
 * exists later; unmatched stars stay literal.
 */
function applyStarRun(rest: string, strong: boolean, em: boolean): StarResult {
  let count = 0;
  while (rest[count] === "*") {
    count += 1;
  }
  if (count === 0) {
    return { strong, em, consumed: 0, literal: "" };
  }
  if (count > 3) {
    return { strong, em, consumed: count, literal: "*".repeat(count) };
  }
  const after = rest.slice(count);
  const lookEm = () => hasStarRunLength(after, 1) || hasStarRunLength(after, 3);
  const lookStrong = () => hasStarRunAtLeast(after, 2);
  let stars = count;
  let nextStrong = strong;
  let nextEm = em;
  if (nextStrong && nextEm) {
    if (stars >= 3) {
      nextStrong = false;
      nextEm = false;
      stars -= 3;
    } else if (stars === 1) {
      nextEm = false;
      stars = 0;
    } else if (stars === 2) {
      nextStrong = false;
      stars = 0;
    }
  } else if (nextStrong) {
    if (stars >= 2) {
      nextStrong = false;
      stars -= 2;
    }
  } else if (nextEm) {
    if (stars >= 1) {
      nextEm = false;
      stars -= 1;
    }
  }
  while (stars > 0) {
    if (!nextStrong && !nextEm) {
      if (stars >= 3 && hasStarRunAtLeast(after, 3)) {
        nextStrong = true;
        nextEm = true;
        stars -= 3;
      } else if (stars >= 2 && lookStrong()) {
        nextStrong = true;
        stars -= 2;
      } else if (stars >= 1 && lookEm()) {
        nextEm = true;
        stars -= 1;
      } else {
        break;
      }
    } else if (nextStrong && !nextEm) {
      if (stars >= 1 && lookEm()) {
        nextEm = true;
        stars -= 1;
      } else {
        break;
      }
    } else if (!nextStrong && nextEm) {
      if (stars >= 2 && lookStrong()) {
        nextStrong = true;
        stars -= 2;
      } else {
        break;
      }
    } else {
      break;
    }
  }
  return {
    strong: nextStrong,
    em: nextEm,
    consumed: count,
    literal: "*".repeat(stars),
  };
}

function tokenize(body: string, linksByIndex: Map<number, PageLink>): Token[] {
  const tokens: Token[] = [];
  let strong = false;
  let em = false;
  let plain = "";
  const flushPlain = () => {
    if (plain.length === 0) {
      return;
    }
    const { open, close } = emphasisSgr(strong, em);
    tokens.push(token(plain, open, close, null, null));
    plain = "";
  };
  let index = 0;
  while (index < body.length) {
    const rest = body.slice(index);
    const reference = /^\[([^\]]+)\]\[(\d+)\]/.exec(rest);
    if (reference !== null) {
      const linkNumber = Number(reference[2]);
      const link = linksByIndex.get(linkNumber);
      const href = link === undefined ? null : safeUrl(link.url);
      if (href !== null) {
        flushPlain();
        const emphasis = emphasisSgr(strong, em);
        tokens.push(
          token(
            reference[1] ?? "",
            emphasis.open + LINK_OPEN,
            LINK_CLOSE + emphasis.close,
            href,
            linkNumber,
          ),
        );
        index += reference[0].length;
        continue;
      }
    }
    const inlineLink = /^\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/.exec(rest);
    if (inlineLink !== null) {
      const href = safeUrl(inlineLink[2] ?? "");
      if (href !== null) {
        flushPlain();
        const emphasis = emphasisSgr(strong, em);
        tokens.push(
          token(
            inlineLink[1] ?? "",
            emphasis.open + LINK_OPEN,
            LINK_CLOSE + emphasis.close,
            href,
            null,
          ),
        );
        index += inlineLink[0].length;
        continue;
      }
    }
    if (rest.startsWith("`")) {
      const closeIndex = rest.indexOf("`", 1);
      if (closeIndex > 0) {
        flushPlain();
        const emphasis = emphasisSgr(strong, em);
        tokens.push(
          token(
            rest.slice(1, closeIndex),
            emphasis.open + REF_OPEN,
            REF_CLOSE + emphasis.close,
            null,
            null,
          ),
        );
        index += closeIndex + 1;
        continue;
      }
    }
    if (rest.startsWith("*")) {
      const action = applyStarRun(rest, strong, em);
      if (action.literal.length > 0 && action.strong === strong && action.em === em) {
        plain += action.literal;
      } else {
        flushPlain();
        strong = action.strong;
        em = action.em;
        plain += action.literal;
      }
      index += action.consumed;
      continue;
    }
    const plainLink = /^\[([^\]]+)\]\(([^\s)]+)\)/.exec(rest);
    if (plainLink !== null) {
      flushPlain();
      const emphasis = emphasisSgr(strong, em);
      tokens.push(token(plainLink[1] ?? "", emphasis.open, emphasis.close, null, null));
      index += plainLink[0].length;
      continue;
    }
    const rawImage = /^!\[([^\]]*)\]\([^)]+\)/.exec(rest);
    if (rawImage !== null) {
      flushPlain();
      const alt = rawImage[1] ?? "";
      const emphasis = emphasisSgr(strong, em);
      tokens.push(
        token(
          alt.length > 0 ? `[image: ${alt}]` : "[image]",
          emphasis.open,
          emphasis.close,
          null,
          null,
        ),
      );
      index += rawImage[0].length;
      continue;
    }
    plain += rest[0] ?? "";
    index += 1;
  }
  flushPlain();
  return tokens;
}

function highlightText(text: string, search: SearchHighlight | undefined): string {
  if (search === undefined) {
    return text;
  }
  const needle = search.query.trim();
  if (needle.length === 0) {
    return text;
  }
  const haystack = text.toLowerCase();
  const lowered = needle.toLowerCase();
  let out = "";
  let position = 0;
  for (;;) {
    const hit = haystack.indexOf(lowered, position);
    if (hit < 0) {
      out += text.slice(position);
      break;
    }
    out += text.slice(position, hit);
    const match = text.slice(hit, hit + needle.length);
    out += search.active ? `\x1b[1;7m${match}\x1b[0m` : `\x1b[7m${match}\x1b[27m`;
    position = hit + needle.length;
  }
  return out;
}

/** Plain visible text of a line, as shown on screen (used for copy/selection). */
export function visibleText(text: string, style: DocStyle, links: readonly PageLink[]): string {
  const clean = stripControl(text);
  if (clean.length === 0) {
    return "";
  }
  const { prefix, body } = prepare(clean, style);
  const linksByIndex = new Map(links.map((link) => [link.index, link]));
  const tokens = tokenize(body, linksByIndex);
  let out = prefix === null ? "" : prefix.text;
  for (const part of tokens) {
    out += part.text;
  }
  return out;
}

function renderTokenText(
  text: string,
  startColumn: number,
  selection: SelectionRange | undefined,
  search: SearchHighlight | undefined,
): string {
  if (selection === undefined) {
    return highlightText(text, search);
  }
  const chars = Array.from(text);
  const endColumn = startColumn + chars.length;
  if (selection.end <= startColumn || selection.start >= endColumn) {
    return highlightText(text, search);
  }
  const localStart = Math.max(0, selection.start - startColumn);
  const localEnd = Math.min(chars.length, selection.end - startColumn);
  const before = chars.slice(0, localStart).join("");
  const inside = chars.slice(localStart, localEnd).join("");
  const after = chars.slice(localEnd).join("");
  return `${highlightText(before, search)}\x1b[7m${inside}\x1b[27m${highlightText(after, search)}`;
}

/**
 * Render one document line with ANSI styling, OSC 8 clickable links and
 * optional search highlighting. Also returns the visible column ranges of
 * every link so the TUI can hit-test mouse clicks.
 */
export function renderLineWithHits(text: string, options: StyleOptions): StyledLine {
  const clean = stripControl(text);
  if (clean.length === 0) {
    return { text: "", hits: [] };
  }
  const { base, prefix, body } = prepare(clean, options.style);
  const linksByIndex = new Map(options.links.map((link) => [link.index, link]));
  const tokens = tokenize(body, linksByIndex);
  if (prefix !== null) {
    tokens.unshift(prefix);
  }
  let out = base;
  let activeHref: string | null = null;
  let reapplyBase = false;
  let column = 0;
  const hits: DraftHit[] = [];
  for (const part of tokens) {
    if (part.href !== activeHref) {
      if (activeHref !== null) {
        out += OSC8_CLOSE;
      }
      if (part.href !== null) {
        out += `\x1b]8;;${part.href}\x1b\\`;
      }
      activeHref = part.href;
    }
    if (reapplyBase) {
      out += base;
      reapplyBase = false;
    }
    out += part.open;
    const focused =
      options.focusedLink !== undefined &&
      options.focusedLink !== null &&
      part.href !== null &&
      part.linkIndex === options.focusedLink;
    if (focused) {
      out += `\x1b[1;7m${part.text}\x1b[0m`;
    } else {
      out += renderTokenText(part.text, column, options.selection, options.search);
    }
    out += part.close;
    if (part.close.length > 0) {
      reapplyBase = true;
    }
    const length = Array.from(part.text).length;
    if (part.href !== null) {
      const last = hits[hits.length - 1];
      if (last !== undefined && last.url === part.href && last.end === column) {
        last.end = column + length;
      } else {
        hits.push({
          start: column,
          end: column + length,
          url: part.href,
          index: part.linkIndex,
        });
      }
    }
    column += length;
  }
  if (activeHref !== null) {
    out += OSC8_CLOSE;
  }
  if (base.length > 0 || reapplyBase) {
    out += "\x1b[0m";
  }
  return { text: out, hits: hits.map((hit) => ({ ...hit })) };
}

/** Render one document line with ANSI styling and OSC 8 clickable links. */
export function renderLine(text: string, options: StyleOptions): string {
  return renderLineWithHits(text, options).text;
}
