# Privacy

ScryNet is local-first and collects **no telemetry**.

## Data stored locally

- Config: `~/.config/scrynet/config.json` (or `$XDG_CONFIG_HOME/scrynet/config.json`).
- State: `~/.local/state/scrynet/` (or `$XDG_STATE_HOME/scrynet/`):
  - `history.json` — visited URLs, titles, timestamps.
  - `bookmarks.json` — saved URLs and titles.
  - `session.json` — open tabs, per-tab history and scroll positions.
  - `cache/` — fetched page bodies (HTML) for the configured TTL.
- Exported markdown files written by `E` in the current working directory.
- State/cache directories are created `0700`; state/cache/export files are `0600`.

## Network behavior

- Pages are fetched directly over HTTP(S) with a transparent `scrynet/<version>` user agent, per-host rate limiting and a local cache.
- Tracking query parameters are stripped before requests.
- If a page is blocked (HTTP 401/403/429/503 or a Cloudflare block page), ScryNet may retry through a reader mirror. The default mirror is the Google Translate proxy rewrite (`<host>.translate.goog`), which sends the target URL to Google. Set `"mirror": { "enabled": false }` in config to stay fully direct.
- If extracted text is below the threshold and `headless.enabled` is true, system Chrome is launched via `playwright-core` and **executes page JavaScript** (blocking heavy subresources and known tracker hosts). Disable with `"headless": { "enabled": false }`.
- Images are fetched only for visible content; literal loopback/private/link-local hosts are refused.

## Clipboard

Copying selected text or pasting uses OSC 52 through your terminal emulator; ScryNet does not access the system clipboard directly.

## Retention and clearing data

- Cache entries expire by `fetch.cacheTtlSeconds` and expired entries are pruned on write.
- History is capped (500 entries), bookmarks/session persist until removed.
- Clear all local data:

```bash
rm -rf ~/.config/scrynet ~/.local/state/scrynet
```

- Clear only cache: `rm -rf ~/.local/state/scrynet/cache`.
- Migration from old `tweb` directories is manual: move `~/.config/tweb` to `~/.config/scrynet` and `~/.local/state/tweb` to `~/.local/state/scrynet` if you want to keep old data.
