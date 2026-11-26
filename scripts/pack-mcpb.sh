#!/usr/bin/env bash
# Builds dist/ and packs a .mcpb that runs on macOS (arm64, x64) and Windows (x64, arm64).
# Dependencies are installed from package-lock.json (npm ci), so the bundle holds exactly the
# versions the tests ran against. npm installs only the current platform's native keyring binary,
# so the others are fetched explicitly and checked against the lockfile's sha512 integrity;
# @napi-rs/keyring picks the right one at runtime.
set -euo pipefail
cd "$(dirname "$0")/.."
VERSION=$(node -p "require('./package.json').version")
STAGE=$(mktemp -d)
trap 'rm -rf "$STAGE"' EXIT

npm run build --silent
cp -R dist manifest.json LICENSE package.json package-lock.json "$STAGE"/
(
  cd "$STAGE"
  npm ci --omit=dev --no-audit --no-fund --ignore-scripts --silent
  # Only now drop dev-only fields: npm ci needs package.json and the lockfile to agree.
  node -e "const f='package.json',p=require('./'+f);delete p.devDependencies;delete p.scripts;require('fs').writeFileSync(f,JSON.stringify(p,null,2)+'\n')"
  for pkg in darwin-arm64 darwin-x64 win32-x64-msvc win32-arm64-msvc; do
    name="@napi-rs/keyring-$pkg"
    read -r version integrity < <(node -e "const l=require('./package-lock.json').packages['node_modules/$name'];if(!l||!l.integrity){process.exit(1)}console.log(l.version,l.integrity)") \
      || { echo "$name is missing from package-lock.json"; exit 1; }
    tgz=$(npm pack --silent "$name@$version")
    actual="sha512-$(openssl dgst -sha512 -binary "$tgz" | openssl base64 -A)"
    if [ "$actual" != "$integrity" ]; then echo "integrity mismatch for $name@$version"; exit 1; fi
    rm -rf "node_modules/$name" && mkdir -p "node_modules/$name"
    tar -xzf "$tgz" -C "node_modules/$name" --strip-components=1
    rm "$tgz"
  done
  rm package-lock.json
)
mkdir -p release
npx -y @anthropic-ai/mcpb@2.1.2 validate "$STAGE/manifest.json"
npx -y @anthropic-ai/mcpb@2.1.2 pack "$STAGE" "release/moodle-study-mcp-$VERSION.mcpb"
ls -la release/
