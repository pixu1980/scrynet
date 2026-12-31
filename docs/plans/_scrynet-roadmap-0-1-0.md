# ScryNet 0.1.0 roadmap implementation

Status: `done`
Notes: Full roadmap before v0.1.0 tag. No tag or release pushed. Phases implemented with conventional commits, tests and gates green. ADR: docs/adr/001-roadmap-0-1-0-ux-privacy-performance-and-integration-architecture.md.
References: [README](../../README.md), [PRIVACY](../../PRIVACY.md), [SECURITY](../../SECURITY.md), [site](../../site/index.html), [config](../../src/config/config.ts), [state](../../src/state/state.ts).

## Dependency graph

```text
WS1 --> WS2
WS1 --> WS3
WS2 --> WS4
WS3 --> WS5
WS4 --> WS6
WS5 --> WS6
WS6 --> WS7
```

Depends on: none

Feeds: none

Shared files: src/config/config.ts, src/state/state.ts, src/tui/app.ts, src/tui/terminal.ts, src/tui/settings.ts, src/index.ts, README.md, PRIVACY.md, site/index.html

Reference: [README](../../README.md)

### WS1 - Navigation and UX

- [x] **WS1-T1** Command palette Ctrl-K with searchable actions, history, bookmarks, themes, settings, data clears and reader/full toggle.
- [x] **WS1-T2** Address bar suggestions from history and bookmarks with Up/Down/Tab/Enter accept and search fallback.
- [x] **WS1-T3** History/bookmarks manager with search, rename bookmark, folders add/move/filter, delete, JSON and Netscape HTML import/export.
- [x] **WS1-T4** Real start page (scrynet://start / about:start) with favorites and most visited history; startPage blank|start|URL.
- [x] **WS1-T5** Custom keymap validated overrides for core actions with defaults, help and tests.
- [x] **WS1-T6** Find bar with live input, match counter, n/N wrap, Enter/Esc and clear UX.
- [x] **WS1-T7** Copy link URL and open in system browser via injectable opener, palette and key.

### WS2 - Reading and extraction

- [x] **WS2-T1** Reader vs full-page mode toggle with reload/apply and persistence.
- [x] **WS2-T2** Read later offline save/list/open/remove with persistence.
- [x] **WS2-T3** Export Markdown/HTML/EPUB (valid minimal EPUB zip) via menu/action.
- [x] **WS2-T4** Additional normalization fixtures and heuristic improvements.
- [x] **WS2-T5** Display-width helper for CJK/emoji/combining chars used in wrapping, tables, truncation, status and tab widths; tests.
- [x] **WS2-T6** Code block/table focus and copy action with visible distinction.
- [x] **WS2-T7** Link preview/status URL on focused or hovered link.

### WS3 - Privacy and security

- [x] **WS3-T1** Private tab mode excluding history/cache/session persistence; clear-on-exit configurable.
- [x] **WS3-T2** Per-site overrides by hostname for headless/mirror/images/tracker-stripping; mirror default off; settings and docs.
- [x] **WS3-T3** Cache disk limits/LRU automatic pruning and confirmation for destructive settings actions.
- [x] **WS3-T4** SSRF hardening for page/headless/mirror/image (private/loopback/link-local + DNS) and dependency audit CI/Dependabot config.
- [x] **WS3-T5** PRIVACY/README/help updates.

### WS4 - Performance

- [x] **WS4-T1** Image prefetch deadline/pool with stable placeholder heights and slow-image tests.
- [x] **WS4-T2** Image disk cache quota/LRU and progressive resize.
- [x] **WS4-T3** HTTP cache size/entry limits, invalidation/LRU and cautious resource prefetch.

### WS5 - Accessibility and i18n

- [x] **WS5-T1** Line-by-line screen-reader mode setting.
- [x] **WS5-T2** Contrast tests for all themes.
- [x] **WS5-T3** Consistent English UI strings and contextual help refresh.

### WS6 - Integrations and CLI

- [x] **WS6-T1** RSS/Atom feed discovery and readable feed view with fixtures.
- [x] **WS6-T2** Bookmark import/export CLI commands.
- [x] **WS6-T3** CLI --dump --json, external editor/pager action, shell completions bash/zsh/fish and man page.
- [x] **WS6-T4** Extractor plugin/hook config-based module/command with docs/tests.

### WS7 - Finish

- [x] **WS7-T1** Full gates: test, type-check, lint, build, site smoke, rule_tool_check.
- [x] **WS7-T2** Settings/help/README/site/docs/ADR/plan updates.
- [x] **WS7-T3** Push all commits to main; no v0.1.0 tag.
