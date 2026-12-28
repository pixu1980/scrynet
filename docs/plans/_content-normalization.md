# Shared content cleanup and dedupe normalization

Status: `done`
Notes: Shared pass implemented in `src/render/normalize.ts`, applied to markdown/export and TUI document building; live-verified on adnkronos.com and ilfattoquotidiano.it; gates and CI green.
References: [ADR](../adr/_pending/shared-content-cleanup-and-dedupe-normalization.md), [README](../../README.md), [normalize.ts](../../src/render/normalize.ts).

## Dependency graph

```text
WS1 --> WS2
WS2 --> WS3
WS3 --> WS4
WS4 --> WS5
```

Depends on: none

Feeds: none

Shared files: src/render/normalize.ts, src/render/markdown.ts, src/render/document.ts, tests/normalize.test.ts

Reference: [normalize.ts](../../src/render/normalize.ts)

### WS1 - Cleanup phase

- [x] **WS1-T1** Normalize CRLF, whitespace runs and blank runs; preserve code blocks, list indentation and table rows.
- [x] **WS1-T2** Remove `Leggi articolo` CTAs and inline author/counter/CTA noise.
- [x] **WS1-T3** Drop `(0)` counters and standalone `(N)` counters; merge first meaningful count onto its author once.
- [x] **WS1-T4** Parse and collapse repeated author bylines/bios (`di <name>`, optional role, avatar image) to one compact first-seen representation per author; drop redundant role-only/empty fragments.
- [x] **WS1-T5** Collapse repeated author bullet lists (`- di X` / `• di X`) into one unique compact list; keep author link markup first-seen.
- [x] **WS1-T6** Drop repeated label-only eyebrows/boilerplate badges (`News to go`) while keeping an isolated label.

### WS2 - Dedupe phase

- [x] **WS2-T1** Collapse consecutive duplicate blocks/paragraphs/headings and duplicated sections ignoring blank lines.
- [x] **WS2-T2** Collapse globally identical repeated blocks/boilerplate across the page.
- [x] **WS2-T3** Preserve distinct links (same text/different URL or ref), list items, repeated table rows, code blocks, link definitions and distinct cards sharing an author.
- [x] **WS2-T4** Compact card title-link + excerpt sequences into per-section bullet lists; drop author/counter clutter per card.
- [x] **WS2-T5** Keep `normalizeMarkdown` idempotent.

### WS3 - Integration

- [x] **WS3-T1** Apply pass in `articleToMarkdown` before export returns.
- [x] **WS3-T2** Apply pass at the start of `buildDocument` for the TUI/document flow.
- [x] **WS3-T3** Keep table/list/code handling and existing markdown/document behavior working.

### WS4 - Tests and live verification

- [x] **WS4-T1** Unit tests for cleanup, dedupe, author byline/bio/list dedupe, counters/CTAs, preservation and idempotence (`tests/normalize.test.ts`).
- [x] **WS4-T2** Pipeline fixtures in `tests/markdown.test.ts`, `tests/document.test.ts`, `tests/extract.test.ts` (adnkronos News to go + ilfattoquotidiano patterns).
- [x] **WS4-T3** Live export check: ilfattoquotidiano.it reduced repetitions/CTAs/counters with distinct links preserved; adnkronos.com has 0 `News to go` with link definitions preserved.

### WS5 - Documentation

- [x] **WS5-T1** ADR `docs/adr/_pending/shared-content-cleanup-and-dedupe-normalization.md`.
- [x] **WS5-T2** Durable plan `docs/plans/_content-normalization.md` and `docs/plans/plan-of-plans.md` registration.
- [x] **WS5-T3** No `CONTEXT.md` update (file does not exist in the repository).
