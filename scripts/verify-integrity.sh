#!/usr/bin/env bash
# Usage: verify-integrity.sh <file.tgz> <sha512-…>
# Exits 1 unless the file's SHA-512 matches the lockfile integrity string (npm's "sha512-<base64>").
set -euo pipefail
file="$1"
expected="$2"
actual="sha512-$(openssl dgst -sha512 -binary "$file" | openssl base64 -A)"
if [ "$actual" != "$expected" ]; then
  echo "integrity mismatch for $(basename "$file")" >&2
  exit 1
fi
