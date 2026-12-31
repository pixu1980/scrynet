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
brew trust pixu1980/scrynet   # required on Homebrew 7+ for third-party taps
brew install scrynet
```

On Homebrew 7 and newer, third-party taps must be trusted before their
formulae can be loaded; `brew trust pixu1980/scrynet` is required once.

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
scrynet --export example.com --format html
scrynet --dump example.com --json # structured URL/title/markdown/text/links/images/source
scrynet --export-bookmarks html
scrynet --import-bookmarks bookmarks.html
scrynet --completions bash
scrynet --man
scrynet --help / --version
```

## Features

- Plain HTTP(S) fetch with transparent `scrynet/<version>` user agent, per-host
  rate limit, timeout, bounded HTTP cache (TTL + LRU entry/byte limits) and
  cache invalidation; page JavaScript never runs on this path.
- Boilerplate pruning + `@mozilla/readability` extraction; reader vs full-page
  pruned-main mode (`R` / `readerMode`); portal/listing pages keep the full feed
  when readability would drop most of it; RSS/Atom feed discovery and reader
  view; configurable extractor module/command hook.
- Optional headless fallback in system Chrome (`playwright-core`) for pages
  that need JavaScript; optional reader mirror fallback (off by default,
  explicit opt-in) for blocked sites; per-site hostname overrides for
  headless, mirror, images and tracker stripping.
- Command palette (`Ctrl-K`) with actions, history/bookmarks, themes, settings,
  data clears and reader/full toggle; address bar suggestions from history and
  bookmarks; bookmarks manager with search, rename, folders, delete and JSON /
  Netscape HTML import/export; history manager; start page (`scrynet://start`
  / `about:start`, `startPage: blank|start|URL`); custom validated keymap;
  live find bar with counter; copy link URL and open in system browser.
- Read later offline pages (save/list/open/remove, persisted), export current
  page as Markdown, HTML or minimal valid EPUB, code/table block focus + copy,
  link URL preview in the status bar.
- Clean markdown rendering with ANSI styling, OSC 8 clickable links, inline
  images (kitty pre-rendered/uploaded with differential placements and scroll
  cropping; iTerm2/sixel) with click-to-zoom modal, bounded image prefetch
  deadline/pool with stable placeholder heights, disk image cache with quota/LRU,
  text selection and clipboard copy/paste via OSC 52.
- Browser-style tabs with marquee titles, hover close button, `+` button,
  session restore, history snapshots, private tabs (no history/cache/session),
  configurable clear-on-exit, bookmarks, in-page search, export.
- Terminal display-width helper for CJK, emoji and combining marks used in
  wrapping, tables, truncation, status and tab widths; line-by-line screen
  reader mode; WCAG contrast checks for all themes.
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
| `o` / `Ctrl-L` / click URL bar | edit the current URL (prefilled); history/bookmark suggestions with `↑↓`/`Tab` accept; double-click selects all, Backspace/Delete clears |
| `Ctrl-K` | command palette: open URL, history/bookmarks, themes, settings, data clears, reader/full, exports, read later, private tab |
| click `←` `→` `↻` on top bar | back / forward / reload (dimmed when unavailable) |
| `b` `f` | back / forward (restores cached rendered snapshot per tab) |
| `Ctrl-R` | reload current page (spinner is shown on the loading tab in the tab strip) |
| `j` `k` `d` `u` `g` `G` / `Space` | scroll line / page / top / bottom |
| `/` / `Ctrl-F` | live find bar with match counter (`Enter` confirm, `Esc` clear, `n`/`N` wrap next/prev) |
| `Tab` / `Shift-Tab` | focus next / previous link or linked image (highlighted placeholder, scrolls into view) |
| `Enter` | follow focused link |
| `1-9` | follow numbered link |
| `m` | toggle bookmark |
| `v` | bookmarks manager: type to filter, `↑↓` select, `Enter` open, `r` rename, `m` move to folder, `f` filter folder, `d` delete, `Esc` close |
| `H` | history manager: type filter, `↑↓`, `Enter` open, `d` delete |
| `R` | toggle reader/full-page mode and reload |
| `L` / `l` | save/remove read later / open read later offline list |
| `y` / `O` | copy focused link URL / open focused link or page in system browser |
| `C` / `c` | focus next code/table block / copy focused or visible block |
| `P` | new private tab (no history, cache or session persistence) |
| `s` / top-right `⚙` | settings overlay (Appearance / Content / Reading / Network / Data / Privacy; persisted in `settings.json` 0600; destructive actions need confirmation) |
| `t` `w` `]` `[` | new tab / close tab / next tab / prev tab |
| `Ctrl-T` `Ctrl-W` | new tab / close tab |
| `E` | export current page markdown to `<slug>.md` in cwd (palette: export Markdown/HTML/EPUB) |
| `e` / `p` | open current markdown in `$VISUAL`/`$EDITOR` / `$PAGER` |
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
   `mirror.baseUrl`. The reader mirror is **off by default**; enable
   `mirror.enabled: true` (or a per-site override) to opt in. Mirrored pages
   are cached under the original URL and the status bar shows
   `Loaded via reader mirror`. Feed URLs (RSS/Atom) are parsed directly into
   the readable document model; HTML pages expose discovered feed links in
   the command palette.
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
   - `~/.local/state/scrynet/` — `history.json`, `bookmarks.json`, `session.json`,
     `settings.json`, `readlater.json`, `cache/`, `image-cache/`
   - State/cache dirs are `0700`, files `0600`; expired cache entries are
     pruned on write; HTTP and image caches enforce entry/byte LRU limits;
     HTML/mirror bodies are capped at 10 MiB. Private tabs skip history, cache
     and session persistence; optional clear-on-exit settings remove cache,
     history and/or session at CLI exit.
   - Migration from old `tweb` dirs is manual: move `~/.config/tweb` to
     `~/.config/scrynet` and `~/.local/state/tweb` to
     `~/.local/state/scrynet` if you want to keep old data.

## Config

All fields are optional and merged over defaults:

```json
{
  "userAgent": "scrynet/0.1.0",
  "fetch": {
    "timeoutMs": 15000,
    "rateLimitPerHostMs": 1000,
    "cacheTtlSeconds": 3600,
    "cacheMaxEntries": 200,
    "cacheMaxBytes": 26214400,
    "imagePrefetchTimeoutMs": 3000,
    "imagePrefetchConcurrency": 5,
    "imagePrefetchMaxImages": 50,
    "imageCacheMaxEntries": 100,
    "imageCacheMaxBytes": 20971520
  },
  "headless": { "enabled": true, "thresholdChars": 300 },
  "mirror": { "enabled": false, "baseUrl": "" },
  "readerMode": "reader",
  "keymap": { "quit": "q", "palette": "ctrl-k" },
  "sites": {
    "example.com": { "headless": false, "mirror": true, "images": "off", "trackerStripping": false }
  },
  "extractor": { "module": "./my-extractor.mjs" },
  "blocklist": [".my-banner", "[id^='promo']"],
  "trackingParams": ["mc_cid", "ref_*"]
}
```

`blocklist` and `trackingParams` append to the built-in lists. Tracking params
match exactly, or by prefix when ending in `*`. `keymap` maps action names to
validated single-character or named keys and rejects duplicates; `sites`
overrides headless/mirror/images/tracker stripping per hostname; `extractor`
is either `module` (default/named `extract` export) or `command` + `args`
(JSON input on stdin, ExtractedPage JSON on stdout; no shell). `mirror` is off
by default. Settings live in `settings.json` (theme, line width, motion,
images, session restore, start page `blank|start|URL`, search engine, reader
mode, keymap, site overrides, clear-on-exit, screen reader, network presets).

## CLI and integrations

```bash
scrynet --dump URL --json          # {url,title,markdown,text,links,images,source}
scrynet --export URL --format html # or md (default), epub
scrynet --import-bookmarks FILE    # JSON or Netscape HTML (auto-detect/--bookmark-format)
scrynet --export-bookmarks html    # json or html
scrynet --completions bash|zsh|fish
scrynet --man
```

Completion files ship in `completions/scrynet.{bash,zsh,fish}` and the man page
in `man/scrynet.1`. Dependency audit runs in CI (`pnpm audit --prod
--audit-level=high`) with weekly Dependabot updates for npm and GitHub Actions.

## Privacy and security

ScryNet collects no telemetry. See [PRIVACY.md](PRIVACY.md) for local data
locations, retention and clearing steps, and [SECURITY.md](SECURITY.md) for
reporting vulnerabilities and known limits (headless Chrome executes page JS,
reader mirror is opt-in and sends the URL to a mirror when enabled, private
tabs, SSRF/DNS checks, cache limits, extractor hooks, OSC 52 clipboard).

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
