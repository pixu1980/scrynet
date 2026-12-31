# Privacy

ScryNet is local-first and collects **no telemetry**.

## Data stored locally

- Config: `~/.config/scrynet/config.json` (or `$XDG_CONFIG_HOME/scrynet/config.json`).
- State: `~/.local/state/scrynet/` (or `$XDG_STATE_HOME/scrynet/`):
  - `history.json` — visited URLs, titles, timestamps.
  - `bookmarks.json` — saved URLs and titles.
  - `session.json` — open tabs, per-tab history and scroll positions (private tabs are never saved).
  - `settings.json` — appearance, reading, privacy, keymap, site overrides and clear-on-exit preferences.
  - `readlater.json` — saved offline pages (markdown, links, images, metadata).
  - `cache/` — fetched page bodies (HTML) with TTL and LRU entry/byte limits.
  - `image-cache/` — downloaded images with TTL and LRU entry/byte limits.
- Exported markdown/HTML/EPUB files and external-editor temp files.
- State/cache directories are created `0700`; state/cache/export files are `0600`.
- Private tabs do not write history, cache or session entries; optional clear-on-exit settings remove cache, history and/or session at CLI exit.

## Network behavior

- Pages are fetched directly over HTTP(S) with a transparent `scrynet/<version>` user agent, per-host rate limiting and a local cache.
- Tracking query parameters are stripped before requests.
- The reader mirror is **off by default**. If you opt in with `"mirror": { "enabled": true }` (or a per-site override), blocked pages may retry through the Google Translate proxy rewrite (`<host>.translate.goog`), which sends the target URL to Google. A custom `mirror.baseUrl` sends it to that service instead.
- If extracted text is below the threshold and `headless.enabled` is true, system Chrome is launched via `playwright-core` and **executes page JavaScript** (blocking heavy subresources and known tracker hosts). Disable with `"headless": { "enabled": false }` or per-site overrides.
- Images are prefetched for displayed page content with a bounded deadline/pool and cached on disk unless private mode is active; timed-out images keep stable placeholders and late results are ignored for layout.
- SSRF hardening refuses loopback/private/link-local literal hosts and performs DNS resolution checks for page, image, headless and mirror fetches where a resolver is available. Tracking query parameters are stripped unless a per-site override disables tracker stripping.
- A configured extractor module/command receives page HTML and URL to produce extracted content; only configure extractors you trust. Extractor commands run without a shell.

## Clipboard

Copying selected text or pasting uses OSC 52 through your terminal emulator; ScryNet does not access the system clipboard directly.

## Retention and clearing data

- Cache entries expire by `fetch.cacheTtlSeconds`; HTTP and image caches prune expired and least-recently-used entries to configured entry/byte limits.
- History is capped (500 entries), bookmarks/session/read-later persist until removed.
- Settings → Data actions require a confirmation step; clear-on-exit settings (`clearCacheOnExit`, `clearHistoryOnExit`, `clearSessionOnExit`) remove selected data when the CLI exits.
- Clear all local data:

```bash
rm -rf ~/.config/scrynet ~/.local/state/scrynet
```

- Clear only cache/images: `rm -rf ~/.local/state/scrynet/cache ~/.local/state/scrynet/image-cache`.
- Migration from old `tweb` directories is manual: move `~/.config/tweb` to `~/.config/scrynet` and `~/.local/state/tweb` to `~/.local/state/scrynet` if you want to keep old data.
