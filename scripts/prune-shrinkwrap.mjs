#!/usr/bin/env node
// Drops development-only entries from npm-shrinkwrap.json before `npm publish`.
// npm installs every entry of a published shrinkwrap, whatever its "dev" flag, so without this a user
// of `npx moodle-study-mcp` gets the test tools too (vitest, typescript…: ~1 GB, with install scripts).
// The repo keeps the full lockfile for `npm ci`; only the published copy is pruned.
import fs from 'node:fs';

const file = process.argv[2] ?? 'npm-shrinkwrap.json';
const lock = JSON.parse(fs.readFileSync(file, 'utf8'));
if (lock.lockfileVersion < 2 || !lock.packages) throw new Error(`${file}: lockfileVersion 2+ with "packages" expected`);

let dropped = 0;
for (const [key, entry] of Object.entries(lock.packages)) {
  if (key !== '' && (entry.dev || entry.devOptional)) {
    delete lock.packages[key];
    dropped++;
  }
}
delete lock.packages['']?.devDependencies;
delete lock.dependencies; // lockfile v1 section, if npm ever writes one again

fs.writeFileSync(file, `${JSON.stringify(lock, null, 2)}\n`);
console.log(`${file}: dropped ${dropped} development-only entries, kept ${Object.keys(lock.packages).length - 1}`);
