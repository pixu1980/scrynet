# ScryNet | Brand system v1.0

## Identity
ScryNet is a terminal-first web browser. The name joins "scry", the act of seeing distant places, and "net", the network. The phonetic nod to science fiction is intentional, but the identity is original: no franchise logo, characters, film typography or visual assets.

Primary promise: **Browse beyond the pixels.**

Campaign line: **Judgment day for bloated browsers.**

Positioning: a tool, not a toy. Technical, direct, irreverent in small doses. Never sacrifice clarity or keyboard access for theatrical style.

- Product: ScryNet
- CLI, package slug: scrynet (availability not verified)
- Wordmark: SCRYNET, seven custom raster glyphs using ASCII '#'.
- Sigil: [>o<], an abstract scrying aperture; useful as a prompt prefix, favicon source or compact terminal mark.
- Reference aesthetic: phosphor terminal, instrument panels, mission control. Avoid film-specific imagery.
- Logo variants: wide (47 columns x 7 rows), compact (19 columns), micro (7 columns). Render monospaced without ligatures, retain whitespace, never wrap. Leave at least one cell around the logo.
- Do not use proportional fonts, distorted glyphs, heavy gradients, forced blinking or redundant ASCII decoration.

## Design language

The palette is defined in tokens.json. Dark surfaces reduce ornamentation; green marks the active system, not all body text. Cyan identifies navigable links, violet visited links, amber warnings, red errors. Use corresponding text labels and/or underline or markers regardless of color.
Prefer user's terminal font: monospace, fixed-width. One cell = unit. Use one column gutter, one row between groups where needed, two-column separation where width permits. Square corners. Single-line borders in ASCII fallback (+ - |). Optional UTF-8 borders are enhancement, never required for meaning.

### Semantic styles
- Canvas: terminal default in ANSI16/plain, void in controlled truecolor UI.
- Surface: grouping, toolbar and panels.
- Foreground: content, not accent-colored paragraphs.
- Secondary: URL metadata, status hints, inactive controls (not essential instructions).
- Border: quiet structural division. For focus, use visible marker and/or reverse video, not only border color.
- Brand: mark, selected mode and primary interaction.
- Link: underlined when ANSI support permits, otherwise a visible index/marker.
- Selected: selection surface + '>' marker or reverse-video; preserve foreground legibility.
- Error: [ERR] with actionable summary; warning: [WARN]; success: [OK].
- Text backgrounds from tokens are intended for an owned canvas; never assume the user's ANSI16 palette has a particular RGB value.

### Layout
1. Command/navigation bar: URL, loading state, current mode.
2. Document viewport: page title, headings, paragraphs, indexed links, form fields.
3. Status bar: contextual keyboard help, current document location and network state.
4. Optional overlay: help, history, bookmarks, downloads, settings.
Use sticky bars sparingly; when rows are scarce, collapse metadata before content. At <32 columns, prefer document-first mode and a short status line; at <28 use micro mark. Avoid required horizontal scrolling. For CJK, combining characters and emoji, measure terminal cell width, not string length; the supplied loader sanitizes diagnostic labels to ASCII instead.

### Components
| Pattern | Example |
|---|---|
| Link | [12] Documentation |
| Focused link | > [12] Documentation |
| Text input | URL: [https://example.org        ] |
| Checkbox | [x] Follow redirects |
| Radio | (*) Compact  ( ) Full |
| Button | [ Open ] |
| Tab | [*] Browse  [ ] History |
| Progress | [####------] 40% (only real measurable progress) |
| Indeterminate | [/] Resolving host |
| Error | [ERR] Host unavailable. Retry with r. |
| Empty | No bookmarks. Press b to save this page. |
| Dialog | Confirm exit? [y] Yes [n] No |
| Status | READY | HTTPS | ? Help |
These are visual conventions, not a browser keymap implementation.

### Proposed keyboard conventions
Tab/Shift+Tab: next/previous focus; arrows: movement; Enter: activate; Esc: cancel/close; /: find; Ctrl+L: address; ?: help; q: quit only outside input mode. Back/forward: Alt+Left/Right when available, configurable alternatives. Provide discoverable commands and overrides. Never trap focus; restore the previous location when dismissing overlays.

### Preflight
Static logo first; show a spinner on the current real initializer. Print final OK/FAIL status as text, fail fast and return the actual error. No mandatory splash duration; do not clear all scrollback or hide the cursor. Production launches should remain silent where appropriate, and transition immediately to content. Suppress animation with user preference; honor NO_COLOR and TERM=dumb; no escapes in redirected output. Use stderr for diagnostics. Keep screen-reader-friendly line-by-line mode.

### Copy system
Operational wording first. Flavor optional in branding, never as the only feedback.
- Launch: SYSTEM ONLINE
- Loading: Resolving host / Fetching document / Rendering page
- Ready: READY
- Invalid URL: [ERR] Invalid URL. Enter a complete address.
- 404: [404] Page not found. Check the address or go back.
- Offline: [OFFLINE] Network unavailable. Check your connection.
- TLS: [ERR] Secure connection failed. Review connection details.
- Shutdown: SESSION CLOSED
- Optional easter egg: Hasta la vista, GUI. (not a status message)
Keep errors accurate, actionable and non-threatening. No fake telemetry or security claims.

### Accessibility and compatibility
Use text equivalents, no color-only state, no mandatory animation, visible focus, clear reading order, short actionable error copy. Contrast targets for owned color surfaces: >=4.5:1 for text, >=3:1 for meaningful non-text indicators. ANSI16 appearance is user-configured and cannot guarantee these values. Preview is a visual design reference, not a certification of a TUI framework or assistive technology. Test actual target terminals with their font, theme, screen reader and locale. No font downloads.

### Rights and naming
The logo and design are newly composed. The name, tagline and references are not trademark-cleared. Check registry/package/domain availability and relevant rights before release; a science-fiction reference does not imply affiliation.
