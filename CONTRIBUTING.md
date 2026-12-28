# Contributing to ScryNet

Thanks for helping improve ScryNet.

## Setup

Requires Node.js >= 22 and pnpm 12.

```bash
pnpm install
pnpm test
pnpm type-check
pnpm lint
pnpm build
```

## Workflow

1. Open an issue or discussion for non-trivial changes.
2. Create a branch and keep commits atomic with Conventional Commit messages (`type(scope): subject`).
3. Add or update tests for behavior changes; keep the suite green.
4. Run `pnpm test`, `pnpm type-check`, `pnpm lint`, `pnpm build` before opening a pull request.
5. Do not commit secrets, local state, or generated `dist/` output.

## Code style

- TypeScript strict, ESM, exact dependency versions.
- Biome formatting/lint (`pnpm format`, `pnpm lint`).
- Keep the TUI theme-safe (monochrome ANSI attributes; no hard-coded truecolor in runtime).
- Never execute page scripts in the HTTP path; headless fallback is opt-in via config.

## Security and privacy

Report vulnerabilities privately per [SECURITY.md](SECURITY.md). Do not include real user browsing data in issues or fixtures.
