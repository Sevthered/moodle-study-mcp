#!/usr/bin/env bash
# Builds dist/ and packs a .mcpb that runs on macOS (arm64, x64) and Windows (x64, arm64).
# npm installs only the current platform's native keyring binary, so the others are added
# explicitly; @napi-rs/keyring picks the right one at runtime.
set -euo pipefail
cd "$(dirname "$0")/.."
VERSION=$(node -p "require('./package.json').version")
STAGE=$(mktemp -d)
trap 'rm -rf "$STAGE"' EXIT

npm run build --silent
cp -R dist manifest.json LICENSE "$STAGE"/
node -e "const p=require('./package.json');delete p.devDependencies;delete p.scripts;require('fs').writeFileSync('$STAGE/package.json',JSON.stringify(p,null,2))"
KEYRING=$(node -p "require('./node_modules/@napi-rs/keyring/package.json').version")
(
  cd "$STAGE"
  npm install --omit=dev --no-audit --no-fund --ignore-scripts --silent
  for pkg in darwin-arm64 darwin-x64 win32-x64-msvc win32-arm64-msvc; do
    npm pack --silent "@napi-rs/keyring-$pkg@$KEYRING" >/dev/null
    mkdir -p "node_modules/@napi-rs/keyring-$pkg"
    tar -xzf "napi-rs-keyring-$pkg-$KEYRING.tgz" -C "node_modules/@napi-rs/keyring-$pkg" --strip-components=1
    rm "napi-rs-keyring-$pkg-$KEYRING.tgz"
  done
)
mkdir -p release
npx -y @anthropic-ai/mcpb@2.1.2 validate "$STAGE/manifest.json"
npx -y @anthropic-ai/mcpb@2.1.2 pack "$STAGE" "release/moodle-study-mcp-$VERSION.mcpb"
ls -la release/
