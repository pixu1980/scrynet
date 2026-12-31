# Architecture Decision Records

Every decision this project has taken, newest first. The numbered files in
this directory are the source of truth; this index is generated from them by
`rule_tool_process_adr`, so editing it by hand is work the next call throws away.

## Index

| #                                                                               | Title                                                               | Date       | Status   | Tags                                           |
| ------------------------------------------------------------------------------- | ------------------------------------------------------------------- | ---------- | -------- | ---------------------------------------------- |
| [001](001-roadmap-0-1-0-ux-privacy-performance-and-integration-architecture.md) | Roadmap 0.1.0 UX, privacy, performance and integration architecture | 2026-12-31 | accepted | tui, privacy, cache, performance, cli, plugins |

## What each decision says

The opening sentence of each decision and of what it cost, lifted from the
file. Where a line stops short the rest is in the ADR.

| ADR                                                                             | Decision                                                                                                                                                                                                                     | Consequence                                                                                                                                                                                                                  |
| ------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [001](001-roadmap-0-1-0-ux-privacy-performance-and-integration-architecture.md) | Keep TUI modes in the existing App state machine with small pure helper modules; persist JSON state under XDG with backward-compatible parsers; default mirror off with per-site overrides; private tabs pass privateMode... | One extraction/render/export path serves TUI, export, feeds and plugins; migrations stay lenient; security posture improves by default; config surface grows and extractor hooks execute user-configured code; DNS checks... |

## By theme

Tags carried by 3 or more decisions. A decision appears under every
theme it carries, and the early ADRs that predate the tag field are listed last.

## Operating rules

- Write an ADR with rule_tool_process_adr when the project ADR policy allows it (default: at handoff; mid-task only under full).
- Never rewrite an accepted decision. Supersede it with a new one that says why.
- Never edit this file. Edit the ADR and let the next call regenerate it.
