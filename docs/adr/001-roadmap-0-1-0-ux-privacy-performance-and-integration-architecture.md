# 001: Roadmap 0.1.0 UX, privacy, performance and integration architecture

- **Date**: 2026-12-31
- **Status**: accepted
- **Tags**: tui, privacy, cache, performance, cli, plugins
- **Author**: pixu1980 <pisuemiliano.1980@gmail.com>

## Context

The 0.1.0 roadmap adds navigation UX, reading tools, privacy controls, performance bounds, accessibility and integrations across TUI state, config/state schemas, fetch pipeline and CLI.

## Decision

Keep TUI modes in the existing App state machine with small pure helper modules; persist JSON state under XDG with backward-compatible parsers; default mirror off with per-site overrides; private tabs pass privateMode through config to skip history/cache/session; file-based bounded HTTP/image caches with TTL+LRU; image prefetch bounded by deadline/concurrency/max with stable placeholders; config-only extractor module/command hook without shell; RSS/Atom parsed into ExtractedPage; extended CLI dump/bookmarks/completions/man.

## Consequences

One extraction/render/export path serves TUI, export, feeds and plugins; migrations stay lenient; security posture improves by default; config surface grows and extractor hooks execute user-configured code; DNS checks skipped for injected test fetchers without resolver; worker-thread decode intentionally not added.

## What would end this

A database-backed session store, worker-based image decode requirement, or plugin sandbox requires revisiting these boundaries.

## Alternatives Considered

1. Separate feature flags and site-specific branches
1. Default-on reader mirror
1. Shell-based extractor command
