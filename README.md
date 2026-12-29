# ScryNet

```text
 ####   ####  ####   ## ##  ##  #  #####  #####
##     ##     ## ##  ## ##  ### #  ##       #
##     ##     ## ##  ## ##  ### #  ##       #
 ###   ##     ####    ###   ## ##  ####     #
   ##  ##     ## ##    #    ## ##  ##       #
   ##  ##     ## ##    #    # ###  ##       #
####    ####  ## ##    #    #  ##  #####    #
```

**Browse beyond the pixels.** Judgment day for bloated browsers.

ScryNet is a terminal-first web browser: it fetches pages over plain HTTP(S),
strips ads, trackers and anti-adblock scripts, extracts the readable content
and renders it as clean markdown in an interactive TUI.

## Install

### Homebrew

```bash
brew tap pixu1980/scrynet https://github.com/pixu1980/scrynet.git
brew install scrynet
```

### GitHub Releases

Download `scrynet-<version>.tar.gz` from
[Releases](https://github.com/pixu1980/scrynet/releases), extract it and run:

```bash
node dist/src/index.js --help
```

### From source

Requires Node.js >= 22 and pnpm 12.

```bash
pnpm install
pnpm build
pnpm link --global   # optional: exposes the `scrynet` command
```

```bash
scrynet                      # restore last session or open the address bar
scrynet example.com          # open a URL directly
scrynet --export example.com # print clean markdown to stdout
scrynet --help / --version
```

## Features

- Plain HTTP(S) fetch with transparent `scrynet/<version>` user agent, per-host
  rate limit, timeout and local cache; page JavaScript never runs on this path.
- Boilerplate pruning + `@mozilla/readability` extraction; portal/listing pages
  keep the full feed when readability would drop most of it.
- Optional headless fallback in system Chrome (`playwright-core`) for pages
  that need JavaScript; optional reader mirror fallback for blocked sites.
- Clean markdown rendering with ANSI styling, OSC 8 clickable links, inline
  images (kitty with chunked transmission, cached placements and scroll
  cropping; iTerm2/sixel) with click-to-zoom modal, text selection and
  clipboard copy/paste via OSC 52.
- Browser-style tabs with marquee titles, hover close button, `+` button,
  session restore, history snapshots, bookmarks, in-page search, export.
- Theme-safe monochrome styling (bold/dim/italic/underline/inverse attributes,
  no hard-coded truecolor).
- Branded TUI loading view on interactive TTY launch: alternate-screen
  full-screen centered ScryNet wordmark by terminal width + tagline while
  configuration, session restore and initial page fetch run; task statuses
  reveal one at a time across a 2000 ms animation (spinners track real running
  state, never fake success) and the view stays visible at least 2000 ms from
  first paint (or until init completes if slower), plain ASCII under
  NO_COLOR/TERM=dumb, nothing written to stderr; never shown for `--export`,
  `--help`, `--version` or non-TTY.

## TUI keys

| Key | Action |
| --- | --- |
| `o` / `Ctrl-L` / click URL bar | edit the current URL (prefilled); double-click selects all, Backspace/Delete clears |
| click `←` `→` `↻` on top bar | back / forward / reload (dimmed when unavailable) |
| `b` `f` | back / forward (restores cached rendered snapshot per tab) |
| `Ctrl-R` | reload current page (spinner is shown on the loading tab in the tab strip) |
| `j` `k` `d` `u` `g` `G` / `Space` | scroll line / page / top / bottom |
| `/` | search in page (`Enter` confirm, `n`/`N` next/prev) |
| `Tab` / `Shift-Tab` | focus next / previous link or linked image (highlighted placeholder, scrolls into view) |
| `Enter` | follow focused link |
| `1-9` | follow numbered link |
| `m` | toggle bookmark |
| `v` | bookmarks list (`1-9` opens, `Esc` closes) |
| `s` / top-right `⚙` | settings overlay (Appearance / Content / Network / Data; persisted in `settings.json` 0600) |
| `t` `w` `]` `[` | new tab / close tab / next tab / prev tab |
| `Ctrl-T` `Ctrl-W` | new tab / close tab |
| `E` | export current page markdown to `<slug>.md` in cwd |
| `Ctrl-C` / `Cmd-C` | copy current selection; `Ctrl-C` quits when no selection |
| `Ctrl-V` / `Cmd-V` | paste clipboard text into URL/search (replaces select-all) |
| `?` | help, `q` quit |
| Mouse | click URL bar to edit; click link to follow; click image column for zoom modal; drag to select any rendered text (release copies via OSC 52); wheel scrolls 1 line per tick; hover tab shows `×` close button |

## How it works

1. **Fetch** — `fetch` with transparent `scrynet/<version>` user agent,
   per-host rate limit, timeout and disk cache. Tracking query parameters are
   removed before the request; URL schemes are restricted to `http:`/`https:`.
2. **Extract** — `pruneBoilerplate` removes navigation, menus, headers,
   sidebars, widgets, banners, ads, search forms and dark-pattern classes,
   protecting blocks with real paragraphs or an `<article>`; blocklist
   selectors remove ads/cookie banners/social widgets/chrome, then
   `@mozilla/readability` picks the main content. Pages are decoded with the
   charset from `Content-Type` or `<meta charset>`. When Readability keeps
   only a fraction of a listing page, extraction falls back to the pruned main
   container so all feed cards survive. Untrusted page strings have C0/C1/DEL
   control characters stripped before storage/rendering.
3. **Fallback** — if extracted text is below `headless.thresholdChars` and
   `headless.enabled` is true, the page is re-rendered in system Chrome via
   `playwright-core` (no bundled browser), blocking images/fonts/stylesheets
   and known tracker hosts. When the site blocks the request (HTTP
   401/403/429/503 or a Cloudflare block page, including after headless),
   ScryNet retries through a reader mirror: by default the Google Translate
   proxy rewrite (`<host>.translate.goog`), or a custom prefix mirror via
   `mirror.baseUrl`. Set `mirror.enabled: false` to stay fully direct.
   Mirrored pages are cached under the original URL and the status bar shows
   `Loaded via reader mirror`.
4. **Render** — HTML becomes markdown; the TUI renders it with ANSI styles
   (bold, italic, heading levels, quotes, bullets, code blocks, rules), a
   2-column left margin with lines capped at 88 columns, and OSC 8 links.
   Wrapping is inline-aware: visible width only, balanced markers (`*`, `**`,
   backticks, `[text][n]` refs) on every wrapped line, nested emphasis
   supported. Reference numbers are hidden from output (`Tab`/`1-9` still
   work). Feed list items compact metadata and titles onto one bullet line
   with hanging indent. Inline images (also inside paragraphs; a linked image
   counts as one image) reserve rows when a terminal image protocol is
   available and render beside following text; collapsed/undecodable images
   stay as clickable underlined `[image: alt]` placeholders opening a centered
   modal. Frames use synchronized updates (`CSI ?2026h/l`), identical frames
   are skipped, unchanged image rows are left untouched, and the kitty
   keyboard protocol + bracketed paste are enabled on supporting terminals.
5. **State** — the session persists every tab with URL, title, per-tab history
   and scroll position; on restart all tabs are restored (active loaded
   immediately, others lazily). XDG directories:
   - `~/.config/scrynet/config.json` (or `$XDG_CONFIG_HOME/scrynet/config.json`)
   - `~/.local/state/scrynet/` — `history.json`, `bookmarks.json`, `session.json`, `cache/`
   - State/cache dirs are `0700`, files `0600`; expired cache entries are
     pruned on write; HTML/mirror bodies are capped at 10 MiB.
   - Migration from old `tweb` dirs is manual: move `~/.config/tweb` to
     `~/.config/scrynet` and `~/.local/state/tweb` to
     `~/.local/state/scrynet` if you want to keep old data.

## Config

All fields are optional and merged over defaults:

```json
{
  "userAgent": "scrynet/0.1.0",
  "fetch": { "timeoutMs": 15000, "rateLimitPerHostMs": 1000, "cacheTtlSeconds": 3600 },
  "headless": { "enabled": true, "thresholdChars": 300 },
  "mirror": { "enabled": true, "baseUrl": "" },
  "blocklist": [".my-banner", "[id^='promo']"],
  "trackingParams": ["mc_cid", "ref_*"]
}
```

`blocklist` and `trackingParams` append to the built-in lists. Tracking params
match exactly, or by prefix when ending in `*`.

## Privacy and security

ScryNet collects no telemetry. See [PRIVACY.md](PRIVACY.md) for local data
locations, retention and clearing steps, and [SECURITY.md](SECURITY.md) for
reporting vulnerabilities and known limits (headless Chrome executes page JS,
reader mirror sends the URL to Google unless disabled, OSC 52 clipboard).

## Development

```bash
pnpm dev            # run the TUI from TypeScript sources
pnpm test           # vitest suite
pnpm type-check     # tsc --noEmit
pnpm lint           # biome check
pnpm build          # emit dist/
```

See [CONTRIBUTING.md](CONTRIBUTING.md), [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md),
[LICENSE](LICENSE) and the brand assets in [brand/](brand/README.md).
