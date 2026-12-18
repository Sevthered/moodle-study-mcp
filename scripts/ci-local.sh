#!/usr/bin/env bash
# Every CI gate, run locally. scripts/gate runs this before a push (with gitleaks first).
# Not run here: the Windows bundle check (needs a Windows host; CI job `bundle-windows`).
set -euo pipefail
cd "$(dirname "$0")/.."
step() { printf '\n== %s\n' "$*"; }

step "one lockfile (npm-shrinkwrap.json ships with the package, so npx installs the tested tree)"
test -f npm-shrinkwrap.json && test ! -e package-lock.json || { echo "expected npm-shrinkwrap.json and no package-lock.json"; exit 1; }
# A Claude Code worktree links node_modules to the main checkout (.claude/settings.json); npm ci
# would empty and refill that shared folder with this branch's tree. Drop the link (rm on a link
# never touches its target) and install a folder of this tree's own.
if [ -L node_modules ]; then rm node_modules; fi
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

step "bundle smoke (text, slide pictures and PDFium drawing through the bundled worker)"
node scripts/bundle-smoke.mjs "$TMP/b" test/fixtures

# SCAN_BASE (set by scripts/gate): scan what HEAD adds since that commit or tree, not the staged diff.
if [ -n "${SCAN_BASE:-}" ]; then
  # The diff below ends in `|| true`: a base it cannot read would scan nothing and pass.
  git rev-parse -q --verify "$SCAN_BASE^{tree}" >/dev/null || { echo "SCAN_BASE '$SCAN_BASE' is not a commit or tree here"; exit 1; }
  what="commits since ${SCAN_BASE:0:12}"; diff_args=("$SCAN_BASE" HEAD)
else what="staged diff"; diff_args=(--cached); fi
step "no secrets or personal data in the $what"
# Tokens are 32 letters/digits, private tokens 64. Known fixture values, Moodle field names and
# GitHub Actions pinned to a commit SHA (`uses: owner/action@<40 hex>`) are allowed.
ADDED=$(git diff "${diff_args[@]}" -U0 -- . ':(exclude)npm-shrinkwrap.json' | grep -E '^\+' | sed -E 's/(uses: [A-Za-z0-9_./-]+@)[0-9a-f]{40}/\1SHA/' | grep -v -E 'FAKE_TOKEN|0123456789abcdef0123456789abcdef|fedcba9876543210fedcba9876543210|PRIVATEPRIVATE|submissiongroupmemberswhoneedtosubmit' || true)
# A here-string, not `printf | grep -q`: under pipefail grep -q's early exit makes printf die of
# SIGPIPE on a large diff, the pipeline counts as failed, and a found token read as none.
if grep -q -E '(^|[^A-Za-z0-9])[A-Za-z0-9]{32,}([^A-Za-z0-9]|$)' <<< "$ADDED"; then
  echo "$what contains a run of 32+ letters/digits — possible token"; exit 1
fi

printf '\nALL GATES PASSED (Windows bundle check not run locally)\n'
