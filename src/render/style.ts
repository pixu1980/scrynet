import type { PageLink } from "../extract/readability.js";
import type { DocStyle } from "./document.js";

export interface SearchHighlight {
  readonly query: string;
  readonly active: boolean;
}

export interface StyleOptions {
  readonly style: DocStyle;
  readonly links: readonly PageLink[];
  readonly search?: SearchHighlight;
}

interface Token {
  readonly text: string;
  readonly open: string;
  readonly close: string;
  readonly href: string | null;
}

const BASE_SGR: Record<DocStyle, string> = {
  heading: "\x1b[1;36m",
  text: "",
  code: "\x1b[32m",
  quote: "\x1b[3;90m",
  list: "",
  image: "\x1b[33m",
  rule: "\x1b[90m",
  links: "\x1b[90m",
};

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

function prepare(text: string, style: DocStyle): { prefix: string; body: string } {
  if (style === "heading") {
    return { prefix: "", body: text.replace(/^#{1,6}\s+/, "") };
  }
  if (style === "quote") {
    return { prefix: "│ ", body: text.replace(/^>\s?/, "") };
  }
  if (style === "list") {
    if (/^[-*+]\s/.test(text)) {
      return { prefix: "• ", body: text.slice(2) };
    }
    return { prefix: "", body: text };
  }
  if (style === "rule") {
    return { prefix: "", body: text.replace(/^-{3,}$/, "───") };
  }
  return { prefix: "", body: text };
}

function tokenize(body: string, linksByIndex: Map<number, PageLink>): Token[] {
  const tokens: Token[] = [];
  let plain = "";
  const flush = () => {
    if (plain.length > 0) {
      tokens.push({ text: plain, open: "", close: "", href: null });
      plain = "";
    }
  };
  let index = 0;
  while (index < body.length) {
    const rest = body.slice(index);
    const reference = /^\[([^\]]+)\]\[(\d+)\]/.exec(rest);
    if (reference !== null) {
      const link = linksByIndex.get(Number(reference[2]));
      const href = link === undefined ? null : safeUrl(link.url);
      if (href !== null) {
        flush();
        tokens.push({ text: reference[1] ?? "", open: "\x1b[4m", close: "\x1b[24m", href });
        tokens.push({
          text: `[${reference[2]}]`,
          open: "\x1b[90m",
          close: "\x1b[39m",
          href: null,
        });
        index += reference[0].length;
        continue;
      }
    }
    const inlineLink = /^\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/.exec(rest);
    if (inlineLink !== null) {
      const href = safeUrl(inlineLink[2] ?? "");
      if (href !== null) {
        flush();
        tokens.push({ text: inlineLink[1] ?? "", open: "\x1b[4m", close: "\x1b[24m", href });
        index += inlineLink[0].length;
        continue;
      }
    }
    const bold = /^\*\*([^*]+)\*\*/.exec(rest);
    if (bold !== null) {
      flush();
      tokens.push({ text: bold[1] ?? "", open: "\x1b[1m", close: "\x1b[22m", href: null });
      index += bold[0].length;
      continue;
    }
    const italic = /^\*([^*]+)\*/.exec(rest);
    if (italic !== null) {
      flush();
      tokens.push({ text: italic[1] ?? "", open: "\x1b[3m", close: "\x1b[23m", href: null });
      index += italic[0].length;
      continue;
    }
    const code = /^`([^`]+)`/.exec(rest);
    if (code !== null) {
      flush();
      tokens.push({ text: code[1] ?? "", open: "\x1b[36m", close: "\x1b[39m", href: null });
      index += code[0].length;
      continue;
    }
    plain += body[index] ?? "";
    index += 1;
  }
  flush();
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

/**
 * Render one document line with ANSI styling, OSC 8 clickable links and
 * optional search highlighting applied to the visible text.
 */
export function renderLine(text: string, options: StyleOptions): string {
  const clean = stripControl(text);
  const { prefix, body } = prepare(clean, options.style);
  const base = BASE_SGR[options.style];
  const linksByIndex = new Map(options.links.map((link) => [link.index, link]));
  const tokens = tokenize(body, linksByIndex);
  if (prefix.length > 0) {
    tokens.unshift({ text: prefix, open: "", close: "", href: null });
  }
  let out = base;
  let activeHref: string | null = null;
  let reapplyBase = false;
  for (const token of tokens) {
    if (token.href !== activeHref) {
      if (activeHref !== null) {
        out += OSC8_CLOSE;
      }
      if (token.href !== null) {
        out += `\x1b]8;;${token.href}\x1b\\`;
      }
      activeHref = token.href;
    }
    if (reapplyBase) {
      out += base;
      reapplyBase = false;
    }
    out += token.open;
    out += highlightText(token.text, options.search);
    out += token.close;
    if (token.close.length > 0) {
      reapplyBase = true;
    }
  }
  if (activeHref !== null) {
    out += OSC8_CLOSE;
  }
  if (base.length > 0 || reapplyBase) {
    out += "\x1b[0m";
  }
  return out;
}
