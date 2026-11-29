#!/usr/bin/env bash
# Every CI gate, run locally. GitHub Actions on the private repo shares a $12/month Free-plan budget
# that is often exhausted; the cluster release CI (option-A poller) will run this same script.
# Not run here: the Windows bundle check (needs a Windows host; CI job `bundle-windows`).
set -euo pipefail
cd "$(dirname "$0")/.."
step() { printf '\n== %s\n' "$*"; }

step "install (clean)";  npm ci --no-audit --no-fund --silent
step "typecheck";        npm run typecheck --silent
step "tests";            npm test --silent
step "bundle";           npm run pack:mcpb --silent >/dev/null

step "bundle smoke (unpacked server answers initialize)"
VERSION=$(node -p "require('./package.json').version")
TMP=$(mktemp -d); trap 'rm -rf "$TMP"' EXIT
npx -y @anthropic-ai/mcpb@2.1.2 unpack "release/moodle-study-mcp-$VERSION.mcpb" "$TMP/b" >/dev/null
node -e "require('$TMP/b/node_modules/@napi-rs/keyring')"
echo '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"ci","version":"0"}}}' \
  | MOODLE_STUDY_CONFIG_DIR="$TMP/cfg" node "$TMP/b/dist/index.js" 2>/dev/null | head -c 2000 > "$TMP/out.json" || true
grep -q '"serverInfo":{"name":"moodle-study-mcp"' "$TMP/out.json"

step "bundle smoke (PDF text and slide pictures through the bundled worker)"
# A file, not --input-type/-e: worker threads inherit those flags and refuse to start.
cat > "$TMP/pdf-smoke.mjs" <<SMOKE
const { makePdf } = await import('$PWD/test/fixtures/make-pdf.ts');
const { extractPdf } = await import('$TMP/b/dist/files/extract.js');
const pages = await extractPdf(new Uint8Array(makePdf([{ lines: ['Bundle smoke: matem\u00e0tiques'] }])));
if (pages[0]?.text.trim() !== 'Bundle smoke: matem\u00e0tiques') { console.error('unexpected text'); process.exit(1); }
const { makeDocx } = await import('$PWD/test/fixtures/make-office.ts');
const { extract } = await import('$TMP/b/dist/files/extract.js');
const units = await extract('docx', new Uint8Array(makeDocx()));
if (!units[0]?.text.startsWith('# Course guide')) { console.error('unexpected docx text'); process.exit(1); }
const { makePicturePptx } = await import('$PWD/test/fixtures/make-office.ts');
const { extractPageImages } = await import('$TMP/b/dist/files/extract.js');
const imgs = await extractPageImages('pptx', new Uint8Array(makePicturePptx()), [1, 2]);
if (!imgs.every((i) => 'jpeg' in i)) { console.error('slide pictures not decoded'); process.exit(1); }
console.log('bundled worker extracts text (PDF and Word) and slide pictures (PNG and JPEG)');
SMOKE
node "$TMP/pdf-smoke.mjs"

step "no secrets or personal data staged"
# Tokens are 32 letters/digits, private tokens 64. Known fixture values and Moodle field names are allowed.
ADDED=$(git diff --cached -U0 -- . ':(exclude)package-lock.json' | grep -E '^\+' | grep -v -E 'FAKE_TOKEN|0123456789abcdef0123456789abcdef|fedcba9876543210fedcba9876543210|PRIVATEPRIVATE|submissiongroupmemberswhoneedtosubmit' || true)
if printf '%s\n' "$ADDED" | grep -q -E '(^|[^A-Za-z0-9])[A-Za-z0-9]{32,}([^A-Za-z0-9]|$)'; then
  echo "staged diff contains a run of 32+ letters/digits — possible token"; exit 1
fi

printf '\nALL GATES PASSED (Windows bundle check not run locally)\n'
