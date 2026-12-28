# ScryNet release prep

Status: `done`
Notes: WS1-WS5 executed on 2026-12-28 in `/Users/emilianopisu/Projects/pixu1980/apps/scrynet` (remote `git@github.com:pixu1980/scrynet.git`). Version 0.1.0, package private, no npm publish, no tags/releases pushed yet. Brand assets original; npm/trademark/domain availability not verified.
References: [README](../../README.md), [PRIVACY](../../PRIVACY.md), [SECURITY](../../SECURITY.md), [brand](../../brand/README.md).

## Dependency graph

```text
WS1 --> WS2
WS1 --> WS3
WS2 --> WS3
WS2 --> WS4
WS4 --> WS5
```

Depends on: none

Feeds: none

Shared files: package.json, README.md, src/config/config.ts, src/index.ts, brand/, site/, .github/workflows/, Formula/scrynet.rb

Reference: [README](../../README.md)

### WS1 - Rebrand tweb to scrynet

- [x] **WS1-T1** Rename package and CLI surface
  - [x] package.json: name `scrynet`, bin `scrynet`, license MIT, repository/homepage/bugs, engines node>=22, packageManager pnpm@12.30.1, private true; lock refreshed.
  - [x] `ScrynetConfig` type rename; CLI USAGE/errors `scrynet`; UA `scrynet/<VERSION>`.
  - [x] Tests updated for name/UA/CLI/dirs.
- [x] **WS1-T2** Rename config and state directories
  - [x] `~/.config/scrynet` and `~/.local/state/scrynet`.
  - [x] No auto-migration; manual mv documented in README/PRIVACY.
- [x] **WS1-T3** Update documentation and scrub old name
  - [x] README rewrite (ScryNet, brand logo/sigil/tagline, install, docs links); old `tweb` mentions remain only in manual migration notes.

### WS2 - Brandkit integration

- [x] **WS2-T1** Import brand artifacts into `brand/` (`wide/compact/micro/sigil/tagline.txt`, `tokens.json`, `BRAND.md`, attribution README) and `site/assets/`; brand logo/sigil/tagline in README, help overlay, terminal title, site.
- [x] **WS2-T2** Interactive TUI loading view (alternate screen: wordmark by width + tagline + real init task status revealed one at a time across a 2000 ms animation, >=2000 ms from first paint, plain under NO_COLOR/TERM=dumb, no stderr output, none for export/help/version/non-TTY); TUI stays monochrome theme-safe (no truecolor runtime changes).
- [x] **WS2-T3** License MIT (2026 Emiliano Pisu); brandkit original work recorded; npm/trademark availability flagged unverified.

### WS3 - GitHub Pages static site

- [x] **WS3-T1** `site/index.html` + external `site/styles.css` + `site/assets/`; relative paths for `/scrynet/`; zero class attributes/inline styles/scripts, no external runtime deps; smoke test added (`tests/site.test.ts`).
- [x] **WS3-T2** `.github/workflows/pages.yml` using Actions artifact deploy to existing Pages (`https://pixu1980.github.io/scrynet/`); no custom domain.

### WS4 - Homebrew tap, formula and tag-driven release workflow

- [x] **WS4-T1** Distribution: GitHub Release tarball `scrynet-0.1.0.tar.gz` with dist + package.json + production node_modules + README/LICENSE; formula in this repo (`Formula/scrynet.rb`); tap via `brew tap pixu1980/scrynet https://github.com/pixu1980/scrynet.git`.
- [x] **WS4-T2** `.github/workflows/release.yml` on `v*`: gates, deterministic `scripts/package-release.sh` + sha256, GitHub Release asset via GITHUB_TOKEN, formula bump commit to main (same repo, `[skip ci]`), Pages deploy. No extra repo/secret; no tag pushed yet.
- [x] **WS4-T3** `Formula/scrynet.rb` validated (`ruby -c`, `brew style` clean); sha256 from local deterministic dry-run package.

### WS5 - Rename project folder and wire remote

- [x] **WS5-T1** Folder renamed to `/Users/emilianopisu/Projects/pixu1980/apps/scrynet`.
- [x] **WS5-T2** Remote `origin git@github.com:pixu1980/scrynet.git` wired; main pushed after gates.

### Cross-cutting hardening (WS2/WS4 scope)

- [x] URL scheme allowlist (http/https only) in normalizeUrl/sanitizeUrl.
- [x] C0/C1/DEL control stripping from untrusted page strings before storage/render.
- [x] State/cache dirs 0700 and files 0600; export files 0600; cache TTL pruning on write.
- [x] 10 MiB cap on HTML and mirror responses (header + actual).
- [x] fetchImage refuses literal loopback/private/link-local hosts.
- [x] CI workflow `.github/workflows/ci.yml` (Node 22, pnpm frozen lockfile, type-check, lint, test, build).

## Open decisions (resolved)

1. Legacy dirs: **no auto-migration**; manual mv documented.
2. Palette: **keep monochrome theme-safe attributes**; no truecolor runtime changes.
3. Brandkit: assets imported; **interactive TUI loading view added** (alternate screen, wordmark by width + tagline + real init task status revealed one at a time across a 2000 ms animation, >=2000 ms from first paint, plain ASCII under NO_COLOR/TERM=dumb, nothing on stderr, none for export/help/version/non-TTY); no other animation changes.
4. Pages: **static site via Actions artifact**, existing Pages workflow build, no custom domain.
5. Homebrew: **release tarball + production node_modules**, formula in this repo, tap `pixu1980/scrynet`.
6. Formula bump: **same-repo commit from release workflow** with GITHUB_TOKEN.
7. Folder rename: **done** (apps/scrynet).
8. Brand assets original; license/attribution recorded; **npm/trademark availability not verified**.
9. Package stays **private: true**; no npm publish.
10. Version **0.1.0**; tags/releases not pushed yet.

## Remaining follow-ups

- Push first tag `v0.1.0` when ready to publish the GitHub Release and exercise the release workflow.
- Verify npm/trademark/domain availability before any public announcement.
