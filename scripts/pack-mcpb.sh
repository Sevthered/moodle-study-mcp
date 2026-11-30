#!/usr/bin/env bash
# Builds dist/ and packs a .mcpb that runs on macOS (arm64, x64) and Windows (x64, arm64).
# Dependencies are installed from npm-shrinkwrap.json (npm ci), so the bundle holds exactly the
# versions the tests ran against. npm installs only the current platform's native keyring binary,
# so the others are fetched explicitly and checked against the lockfile's sha512 integrity;
# @napi-rs/keyring picks the right one at runtime.
set -euo pipefail
cd "$(dirname "$0")/.."
ROOT=$PWD
VERSION=$(node -p "require('./package.json').version")
STAGE=$(mktemp -d)
trap 'rm -rf "$STAGE"' EXIT

# A clean build: tsc never deletes output whose source is gone, and dist/ is copied as it is.
rm -rf dist
npm run build --silent
cp -R dist manifest.json LICENSE THIRD_PARTY_NOTICES.md package.json npm-shrinkwrap.json "$STAGE"/
(
  cd "$STAGE"
  npm ci --omit=dev --no-audit --no-fund --ignore-scripts --silent
  # Only now drop dev-only fields: npm ci needs package.json and the lockfile to agree.
  node -e "const f='package.json',p=require('./'+f);delete p.devDependencies;delete p.scripts;require('fs').writeFileSync(f,JSON.stringify(p,null,2)+'\n')"
  for pkg in darwin-arm64 darwin-x64 win32-x64-msvc win32-arm64-msvc; do
    name="@napi-rs/keyring-$pkg"
    read -r version integrity < <(node -e "const l=require('./npm-shrinkwrap.json').packages['node_modules/$name'];if(!l||!l.integrity){process.exit(1)}console.log(l.version,l.integrity)") \
      || { echo "$name is missing from npm-shrinkwrap.json"; exit 1; }
    tgz=$(npm pack --silent "$name@$version")
    "$ROOT/scripts/verify-integrity.sh" "$tgz" "$integrity" || { echo "refusing to bundle $name@$version"; exit 1; }
    rm -rf "node_modules/$name" && mkdir -p "node_modules/$name"
    tar -xzf "$tgz" -C "node_modules/$name" --strip-components=1
    rm "$tgz"
  done
  rm npm-shrinkwrap.json
  # @hyzyla/pdfium: Node loads dist/index.esm.js + dist/pdfium.wasm. The browser, CDN, worker and
  # CommonJS entries, the type declarations and the 7 MB base64 copy of the wasm are never loaded.
  (cd node_modules/@hyzyla/pdfium/dist && rm -f pdfium.wasm.base64-*.js index.esm.base64.js index.esm.browser.js index.esm.cdn.js index.esm.worker.js index.cjs ./*.d.ts ./*.d.cts ./*.map && rm -rf vendor worker)
  test -f node_modules/@hyzyla/pdfium/dist/index.esm.js && test -f node_modules/@hyzyla/pdfium/dist/pdfium.wasm
)
mkdir -p release
npx -y @anthropic-ai/mcpb@2.1.2 validate "$STAGE/manifest.json"
npx -y @anthropic-ai/mcpb@2.1.2 pack "$STAGE" "release/moodle-study-mcp-$VERSION.mcpb"
ls -la release/
