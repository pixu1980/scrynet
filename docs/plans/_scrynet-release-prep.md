# ScryNet release prep

Status: `planned`
Notes: release-prep plan only — no push, no GitHub repo creation, no Pages enablement and no folder rename until explicit go-ahead. Target remote (not created): `git@github.com:pixu1980/scrynet.git`. Current folder: `/Users/emilianopisu/Projects/pixu1980/apps/tweb`.
References: [README](../../README.md), [ADR pending](../../docs/adr/_pending/terminal-browser-over-plain-http-with-readability-extraction.md), brandkit source `~/Downloads/scrynet-brandkit/README.md` (local, non-repo).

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

Shared files: package.json, README.md, src/config/config.ts, src/index.ts, docs/plans/

Reference: [README](../../README.md)

### WS1 - Rebrand tweb to scrynet

- [ ] **WS1-T1** Rename package and CLI surface
  - [ ] package.json: name `scrynet`, bin `scrynet`, repository/homepage/bugs for `git@github.com:pixu1980/scrynet.git`, update description; refresh pnpm-lock.yaml.
  - [ ] src/index.ts: USAGE/help/error strings use `scrynet`; version output unchanged semantics.
  - [ ] src/config/config.ts: default user agent `scrynet/<VERSION>`.
  - [ ] Update tests and fixtures expecting `tweb` (UA, CLI usage, mirror tests).
- [ ] **WS1-T2** Rename config and state directories
  - [ ] src/config/paths.ts: `~/.config/scrynet` and `~/.local/state/scrynet`.
  - [ ] Decide legacy `tweb` migration policy (see Open decisions 1); implement only if chosen.
  - [ ] Update tests for XDG paths and state/session fixtures.
- [ ] **WS1-T3** Update documentation and scrub old name
  - [ ] README.md: title ScryNet, CLI examples `scrynet`, brand copy (tagline).
  - [ ] Grep repo for `tweb` in src/tests/README/package.json; only intentional migration notes remain.
  - [ ] Verify `pnpm test`, `pnpm lint`, `pnpm type-check`, `pnpm build`.

### WS2 - Brandkit integration

- [ ] **WS2-T1** Import brand artifacts into the repo
  - [ ] Copy `assets/{wide,compact,micro,sigil,tagline}.txt`, `design/tokens.json`, `design/BRAND.md` into repo (proposed `brand/` + `src/brand/` adapter).
  - [ ] Add runtime constants/marks (wide/compact/micro/sigil/tagline, spinner `|/-\\`, copy strings: SYSTEM ONLINE, READY, [ERR], SESSION CLOSED).
  - [ ] Port brandkit checks (`tests/brand.test.mjs`) into the project test suite.
- [ ] **WS2-T2** Wire startup preflight and brand surfaces
  - [ ] Adapter for `preflight` style sequential initializers (config load, session restore, active page fetch) on stderr, TTY + NO_COLOR + TERM=dumb aware, before alternate screen.
  - [ ] Adopt brand tokens where they fit current monochrome/ANSI-safe UI and overlays without breaking theme-safe styling (Open decisions 2-3).
  - [ ] Optional exit copy SESSION CLOSED; keep redirected output escape-free.
- [ ] **WS2-T3** Licensing and naming checks
  - [ ] Document brandkit license/attribution policy and confirm package/npm/domain/trademark availability before release (Open decision 8).

### WS3 - GitHub Pages static site

- [ ] **WS3-T1** Build static site content
  - [ ] Create `site/` from brandkit `preview/index.html`, assets and tokens plus install/usage/links sections; no CDN, fonts or external runtime deps.
  - [ ] Make asset links relative for project page base path `https://pixu1980.github.io/scrynet/`.
  - [ ] Add local preview script and smoke check (assets/links resolve).
- [ ] **WS3-T2** Add Pages workflow (do not enable Pages now)
  - [ ] `.github/workflows/pages.yml`: validate site, `actions/configure-pages`, `actions/upload-pages-artifact`, `actions/deploy-pages` on main changes; permissions pages/id-token.
  - [ ] Validate YAML locally; document that enabling Pages requires manual approval.

### WS4 - Homebrew tap, formula and tag-driven release workflow

- [ ] **WS4-T1** Choose distribution mechanism (Open decision 5)
  - [ ] Compare release tarball + pnpm prod deps (Node runtime), single-file bundle via esbuild, or npm publish; record decision.
  - [ ] Document install paths: Homebrew, GitHub Release, from source.
- [ ] **WS4-T2** Add tag-driven release workflow
  - [ ] `.github/workflows/release.yml` on `v*`: gates, build, package artifact, compute sha256, create GitHub Release (no push/tag yet).
  - [ ] Decide secret/token flow for tap updates (Open decision 6); document required repository secrets.
- [ ] **WS4-T3** Create Homebrew formula/tap definition
  - [ ] Formula (target tap e.g. `pixu1980/homebrew-scrynet` or `homebrew-tap`, Open decision 5) installing released artifact and exposing `scrynet`.
  - [ ] Automate formula bump from release workflow via PR or token (chosen in WS4-T2).
  - [ ] Dry-run formula locally where possible without publishing tap.

### WS5 - Rename project folder and wire remote

- [ ] **WS5-T1** Rename folder at approved time
  - [ ] Confirm clean tree and no running shells inside `apps/tweb`; rename `/Users/emilianopisu/Projects/pixu1980/apps/tweb` to `/Users/emilianopisu/Projects/pixu1980/apps/scrynet` (Open decision 7).
  - [ ] Update `pixu1980-apps.code-workspace` and plan/doc paths; verify git history intact; refresh `.tokensave` index if needed.
  - [ ] Re-run gates from new path.
- [ ] **WS5-T2** Wire target remote only when approved
  - [ ] `git remote add origin git@github.com:pixu1980/scrynet.git` and first push remain manual, explicitly approved steps (not part of this plan execution).

## Open decisions (answer before executing the related WS)

1. Legacy data migration: auto-migrate `~/.config/tweb` + `~/.local/state/tweb` into `scrynet` dirs on first run, or start fresh and document manual move?
2. Palette: keep theme-safe monochrome attributes with brand ANSI16 accents only in chrome/overlays, or allow truecolor tokens on owned surfaces?
3. Startup preflight: full brandkit preflight (static logo + spinner on real initializers, SYSTEM ONLINE) vs minimal static banner vs helper opt-in only? Silence threshold for fast launches?
4. Pages: publish `site/` via Actions artifact (proposed) vs `gh-pages` branch; custom domain or `pixu1980.github.io/scrynet/` only?
5. Homebrew distribution: release tarball + `pnpm install --prod` at formula build (Node dependency) vs esbuild single-file bundle vs npm package publish; tap repo name (`homebrew-scrynet` vs `homebrew-tap`)?
6. Tap update automation: direct push with fine-grained token vs PR via bot; which secrets/accounts?
7. Folder rename timing: after WS1 commit (now) vs as final step before adding remote? Any other path references (pi session cwd, workspace, scripts)?
8. Brandkit license/attribution and name/trademark/npm/domain availability checks: who confirms and where documented?
9. Package private flag: keep `private: true` (GitHub Releases/Homebrew only) or publish to npm?
10. Versioning: stay `0.1.0` until first release tag `v0.1.0`? Any changelog/release-note tooling to add?
