#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

VERSION="$(node -p "require('./package.json').version")"
OUT_DIR="${RELEASE_OUT_DIR:-release}"
STAGE="$(mktemp -d)"
trap 'rm -rf "$STAGE"' EXIT

mkdir -p "$OUT_DIR"
mkdir -p "$STAGE/pkg"
cp -R dist "$STAGE/pkg/dist"
cp package.json pnpm-lock.yaml pnpm-workspace.yaml README.md LICENSE "$STAGE/pkg/"

(
  cd "$STAGE/pkg"
  pnpm install --prod --frozen-lockfile --ignore-scripts --config.node-linker=hoisted >/dev/null
)
rm -f "$STAGE/pkg/pnpm-lock.yaml" "$STAGE/pkg/pnpm-workspace.yaml"
find "$STAGE/pkg/node_modules" -type d -name ".bin" -prune -exec rm -rf {} + 2>/dev/null || true
rm -rf "$STAGE/pkg/node_modules/.pnpm" "$STAGE/pkg/node_modules/.modules.yaml" "$STAGE/pkg/node_modules/.pnpm-workspace-state-v1.json"

OUT="$OUT_DIR/scrynet-${VERSION}.tar.gz"
node scripts/package-release.mjs "$STAGE/pkg" "$OUT"
echo "$OUT"
