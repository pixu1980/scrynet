# Pending: Terminal browser over plain HTTP with readability extraction

- **Date**: 2026-12-25
- **Status**: accepted
- **Tags**: architecture, fetch, tui, privacy
- **Author**: Emiliano Pisu <emiliano.pisu@webidoo.com>

## Context

ScryNet is a single-user terminal browser that must read pages cleanly, strip ads/tracking, and avoid executing site scripts. Everything runs in the terminal; the project starts empty; config lives in XDG dirs and state is local.

## Decision

Fetch pages with HTTP (Node 22 fetch), never run page JavaScript; extract main content with @mozilla/readability on a linkedom DOM after removing a selector blocklist and tracking query params; if extraction yields under a configurable threshold, fall back to playwright-core with system Chrome; render in a custom ANSI TUI with kitty/sixel/alt-text image fallback.

## Consequences

No script, tracker or anti-adblock execution on the HTTP path; fast and testable pipeline; sites that require JS need the headless fallback and system Chrome must be installed; custom ANSI renderer means owning viewport, keys and image escapes.

## What would end this

A site set requires JS rendering for most pages, or the custom ANSI renderer blocks needed UI features.

## Alternatives Considered

1. Headless browser always on
1. HTTP only with no fallback
1. Ink/OpenTUI for the terminal UI
