# tweb

Clean terminal browser: fetches a page over plain HTTP, strips ads, trackers and
anti-adblock scripts, extracts the readable content and renders it as markdown
in an interactive TUI.

## Install and run

```bash
pnpm install
pnpm build
pnpm link --global   # optional: exposes the `tweb` command
```

```bash
tweb                     # restore last session or open the address bar
tweb example.com         # open a URL directly
tweb --export example.com  # print clean markdown to stdout
tweb --help / --version
```

Requires Node 22+ and an interactive terminal (TTY) for browsing.

## TUI keys

| Key | Action |
| --- | --- |
| `o` / `Ctrl-L` / click URL bar | edit the current URL (prefilled, cursor at end); double-click the URL text to select all, then Backspace/Delete clears it or typing replaces it |
| click `←` `→` `↻` on top bar | back / forward / reload; each button owns a 4-column hit cell (dimmed and inert when unavailable) |
| `/` | search in page (`Enter` confirm, `n`/`N` next/prev) |
| `j` `k` `d` `u` `g` `G` | scroll line / page / top / bottom |
| `b` `f` | back / forward (restores the cached rendered snapshot per tab, no refetch) |
| `Ctrl-R` | reload current page (the top URL bar shows `⠋ Loading <url>` with a spinner while fetching) |
| `Space` `d` `u` | page down / page up |
| `m` | toggle bookmark |
| `v` | bookmarks list (`1-9` opens, `Esc` closes) |
| `Ctrl-T` `Ctrl-W` | new tab / close tab (Chrome-style) |
| `t` `w` `]` `[` | new tab / close tab / next tab / prev tab |
| `E` | export current page markdown to `<slug>.md` in cwd |
| Mouse | click URL bar to edit; click a link to follow it in tweb; click an image (its left column) to open a centered zoom modal (click outside or `Esc` closes it); drag to select any rendered text — viewport, overlays, top bar, status bar, modal — (release copies it via OSC 52; `Esc` clears selection); wheel scrolls 1 line per tick (smooth on trackpad, horizontal gestures ignored) |
| `Tab` / `Shift-Tab` | focus next / previous link (highlighted inverse+bold, scrolls into view) |
| `Enter` | follow the focused link (when none focused, does nothing) |
| `1-9` | follow numbered link |
| `Ctrl-C` / `Cmd-C` | copy current selection (any mode); `Ctrl-C` quits when there is no selection |
| `Ctrl-V` / `Cmd-V` | paste clipboard text into the URL or search field (replaces a select-all); terminal paste (bracketed paste) works too |
| `?` | help, `q` quit |

## How it works

1. **Fetch** — `fetch` with a transparent `tweb/<version>` user agent, per-host
   rate limit, timeout and disk cache. Tracking query parameters are removed
   before the request; page JavaScript never runs.
2. **Extract** — `pruneBoilerplate` removes navigation, menus, headers,
   sidebars, widgets, banners, ads, search forms and dark-pattern classes (by
   tag, role and class/id), protecting blocks that contain real paragraphs or
   an `<article>`; blocklist selectors then remove ads, cookie/consent
   banners, social widgets and chrome (`script`/`style`/`iframe`/`nav`/
   `footer`), and `@mozilla/readability` picks the main content. Pages are
   decoded with the charset from `Content-Type` or `<meta charset>` (latin-1
   sites no longer produce mojibake). Image-only thumbnail links whose alt
   text is headline-length are dropped; decorative `alt=""` and SVG images
   are skipped, so div-soup portals (e.g. hwupgrade.it) render as compact
   link cards instead of menus and empty image blocks. When Readability keeps
   only a fraction of a listing page (paragraphs < 25% of pruned text, ≥12
   links, extracted text < 50% of pruned text — e.g. hwupgrade.it), extraction
   falls back to the pruned main container (`main`, `[role=main]`, `#main`,
   `#content`) so all feed cards survive instead of only the featured block.
   Additional tokens cover
   author directories (`author-grid`), leaderboards, sponsored cards,
   screen-reader duplicates and hidden overlays; `<time>` metadata is cleaned
   ("Article on Nov 18, 2026" → "Nov 18, 2026") and feed headings keep their
   styling even when wrapped beside an image (no leaked `###`/`-` markers).
3. **Fallback** — if extracted text is below `headless.thresholdChars` and
   `headless.enabled` is true, the page is re-rendered in system Chrome via
   `playwright-core` (no bundled browser), blocking images/fonts/stylesheets
   and known tracker hosts. If Chrome is missing the HTTP result is kept with
   a warning. When the site blocks the request (HTTP 401/403/429/503 or a
   Cloudflare block page, including after headless), tweb retries through a
   reader mirror: by default the Google Translate proxy rewrite
   (`<host>.translate.goog`), or a custom prefix mirror configured with
   `mirror.baseUrl` (e.g. `https://freedium.cfd/`). Set `mirror.enabled` to
   `false` to stay fully direct. Mirrored pages are cached under the original
   URL and the status bar shows `Loaded via reader mirror`.
4. **Render** — HTML becomes markdown; the TUI renders it with ANSI styles
   (bold, italic, heading levels by color/underline, quotes with bar, bullets,
   code blocks, full-width rules), a 2-column left margin with lines capped at
   88 columns, and OSC 8 links. Styling is theme-safe and monochrome: bold,
   dim, italic, underline and inverse attributes only, no color codes, so it
   inherits the terminal palette in light and dark themes. The top bar has
   clickable `←` `→` `↻` buttons (dimmed when disabled) followed by URL and
   title. A blank spacer row separates it from the browser-style tab strip below (`  1: title   │   2: title   …` with 2-column left padding and 3-column right padding per cell; active tab in reverse video, inactive dim): clicking a tab cell switches to it, hovering a tab reveals a `×` button inside the right padding (` × `; click it to close that tab; highlighted when hovered), a `+` button after the tabs opens a new tab (reverse when hovered), the strip row is left blank after its cells (no duplicated horizontal rule: only the separator row below is drawn), the active tab title marquee-scrolls inside its cell when too long at a slow pace (one character every 320 ms, smoothed by 50 ms ticks with a time accumulator), overflow scrolls a window around the active tab, and a dim rule row separates the strip from the content. Scrollable pages show a thin scrollbar in the rightmost column (`┃` thumb bold over a dim `│` track, one column reserved from the content width). A dim rule separates the status bar from the viewport; the status
   bar always shows adaptive contextual key hints (shortened as width
   shrinks), plus navigation metadata on the right: scroll %, search match
   counter, tab index, source badge (`mirror`/`headless`), `cache`, link and
   image counts. Notices share the left side while hints stay visible. Link-list
   sections and Medium boilerplate lines (member-only label, read time,
   "Read this story for free", "Press enter or click to view image") are
   filtered from the TUI view while `--export` keeps the full markdown with
   its Links section. Anchors with fragment/relative targets render as plain
   visible text (never raw markdown), SVG and icon-size images (≤48 px) or
   undecodable images collapse to a single `[image: alt]` line with no
   reserved rows, and bracket-only fragments around inline images are dropped. Clicking a link with the mouse navigates inside tweb
   (SGR mouse tracking, released on exit); in terminals that activate OSC 8
   hyperlinks the URL also opens in the system browser. Inline images (also
   inside paragraphs; a linked image counts as one image) reserve 8 rows when
   a terminal image protocol is available (0 rows otherwise) and render
   as kitty graphics, iTerm2 inline images or sixel. Their pixel dimensions
   preserve the aspect ratio: columns/rows are fitted to a 8-row box assuming
   a 2:1 cell aspect (a square image is 16 columns × 8 rows). PNG/JPEG are
   supported: for kitty, JPEG is decoded and re-encoded as PNG; for sixel,
   PNG (RGB, RGBA, palette) and JPEG are decoded and downscaled; tmux
   passthrough is added automatically when `$TMUX` is set. Kitty images are
   cleared at the start of every frame (`a=d,d=a`) so they scroll with the
   text instead of sticking to old rows. Unsupported terminals keep the
   `[img N: alt] URL` placeholder and images never paint over the status bar.
   Collapsed or undecodable images (WebP, SVG, icons, failed downloads) stay
   as clickable underlined `[image: alt]` placeholders: clicking opens the
   centered image modal, which shows the alt text and URL even when the
   terminal has no image protocol or the format is unsupported.
   Images are laid out at the left of their following text: the image box
   (fitted to at most a third of the content width, 8 rows) sits in the left
   column while the next text wraps in the remaining width, returning to full
   width once the image rows are consumed. Clicking the image column opens a
   centered modal on the full screen: the image is fitted to the terminal
   (same aspect math), borders show the alt text and URL; click outside the
   picture or press `Esc` to close. Frames are wrapped in a synchronized
   update (`CSI ?2026h/l`) so images do not flicker while scrolling; identical
   frames are skipped (wheel at the scroll end repaints nothing), unchanged
   image rows are left untouched (signature check: selection or text repaint
   does not clear/re-emit images, so nothing jumps while dragging); when the
   image signature changes — including navigating to a page with no images —
   a clear-all is sent before repainting, so old images never stick across
   pages, navigation
   shows a loading spinner with the pending URL in the top bar, and the
   kitty keyboard protocol is enabled on supporting terminals so `Cmd-C`/
   `Cmd-V` arrive as keys, along with bracketed paste (`CSI ?2004h`).
5. **State** — XDG directories:
   - `~/.config/tweb/config.json` (or `$XDG_CONFIG_HOME/tweb/config.json`)
   - `~/.local/state/tweb/` — `history.json`, `bookmarks.json`, `session.json`, `cache/`

## Config

All fields are optional and merged over defaults:

```json
{
  "userAgent": "tweb/0.1.0",
  "fetch": { "timeoutMs": 15000, "rateLimitPerHostMs": 1000, "cacheTtlSeconds": 3600 },
  "headless": { "enabled": true, "thresholdChars": 300 },
  "mirror": { "enabled": true, "baseUrl": "" },
  "blocklist": [".my-banner", "[id^='promo']"],
  "trackingParams": ["mc_cid", "ref_*"]
}
```

`blocklist` and `trackingParams` append to the built-in lists. Tracking params
match exactly, or by prefix when ending in `*`.

## Development

```bash
pnpm dev            # run the TUI from TypeScript sources
pnpm test           # vitest suite
pnpm type-check     # tsc --noEmit
pnpm lint           # biome check
pnpm build          # emit dist/
```

Tests cover URL sanitization, rate limiting, cache, extraction, markdown
rendering, image protocols and sixel encoding, headless blocking and fallback
pipeline, terminal key parsing, screen frames, state persistence, TUI state
machine and CLI behaviour.
