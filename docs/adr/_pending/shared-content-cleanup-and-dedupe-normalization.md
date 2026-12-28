# Pending: Shared content cleanup and dedupe normalization

- **Date**: 2026-12-29
- **Status**: accepted
- **Tags**: rendering, extraction, normalization, tui, export
- **Author**: Emiliano Pisu <pisuemiliano.1980@gmail.com>

## Context

Extraction and markdown conversion can leave repeated card chrome: eyebrow badges, author bylines and bios, comment counters, CTA labels, repeated author lists, duplicate titles/excerpts/paragraphs. Sites such as adnkronos.com and ilfattoquotidiano.it exposed large repeated runs in `--export` and in the TUI, and fixing each site separately would scatter ad-hoc filters across extraction and rendering.

## Decision

Keep one shared, pure, idempotent normalization pass in `src/render/normalize.ts` (`normalizeMarkdown`) and apply it at both boundaries: `articleToMarkdown` for export and `buildDocument` for the TUI/document flow.

The pass has two explicit phases:

1. **Cleanup**: normalize line endings, spaces and blank runs; drop `Leggi articolo` CTAs; drop standalone/empty counters (`(0)` and standalone `(N)`), merging the first meaningful count onto its author; strip inline author/counter/CTA noise; parse and collapse repeated author bylines and bio blocks (`di <name> [(N)]`, optional role, optional avatar) to one first-seen author representation; collapse repeated author bullet lists into one unique list; drop repeated label-only eyebrows/boilerplate badges.
2. **Dedupe**: collapse consecutive repeated blocks (ignoring blank lines, including repeated sections) and identical repeated blocks across the page; compact card title-link + excerpt sequences into per-section bullet lists; preserve distinct links, list items, table rows, code blocks and link definitions; do not merge cards that share an author.

The pass never mutates the DOM, does not depend on site names, keeps the `## Links` reference block intact, and is idempotent (`normalizeMarkdown(normalizeMarkdown(x)) === normalizeMarkdown(x)`).

## Consequences

Export and TUI share one normalization behavior and one test surface. Output is much shorter and cleaner on noisy portals without changing extraction selectors. Risk: a legitimate one-off short label repeated three or more times may be treated as boilerplate; distinct links/list items/tables are protected and covered by regression tests. Site-specific extraction quirks still belong in extraction/blocklist logic, not in this pass.

## What would end this

Markdown/document output models diverge enough that a shared pass cannot serve both, or formatting requirements require structured card metadata that markdown cannot represent.

## Alternatives Considered

1. Site-specific filters in `strip.ts` and `markdown.ts` (rejected: scattered and brittle).
2. Dedupe only in the TUI renderer (rejected: export would stay noisy).
3. Structural DOM-only cleanup before Readability (rejected: author/counter/card patterns often only become visible in rendered markdown).
