import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const script = path.join(import.meta.dirname, '..', 'scripts', 'verify-integrity.sh');
const run = (file: string, integrity: string) => {
  try {
    execFileSync(script, [file, integrity], { stdio: 'pipe' });
    return { code: 0, err: '' };
  } catch (e) {
    const x = e as { status: number; stderr: Buffer };
    return { code: x.status, err: x.stderr.toString() };
  }
};

describe('pack-mcpb integrity check (native keychain binaries for other platforms)', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mss-pack-'));
  const file = path.join(dir, 'keyring-win32-x64-msvc-1.0.0.tgz');
  fs.writeFileSync(file, 'pretend tarball');
  const good = `sha512-${crypto.createHash('sha512').update('pretend tarball').digest('base64')}`;

  // The shell script runs only inside pack-mcpb.sh, which builds the bundle on Linux or macOS.
  const sh = it.skipIf(process.platform === 'win32');

  sh('accepts a tarball whose SHA-512 matches the lockfile', () => {
    expect(run(file, good).code).toBe(0);
  });

  sh('refuses a tampered tarball or a wrong lockfile entry', () => {
    fs.writeFileSync(path.join(dir, 'tampered.tgz'), 'pretend tarball!');
    const r = run(path.join(dir, 'tampered.tgz'), good);
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/integrity mismatch for tampered\.tgz/);
    expect(run(file, `sha512-${'A'.repeat(86)}==`).code).toBe(1);
    expect(run(file, '').code).toBe(1);
  });

  it('pack-mcpb.sh uses this check for every fetched binary', () => {
    const pack = fs.readFileSync(path.join(import.meta.dirname, '..', 'scripts', 'pack-mcpb.sh'), 'utf8');
    expect(pack).toMatch(/verify-integrity\.sh" "\$tgz" "\$integrity" \|\| \{ echo "refusing to bundle/);
  });
});

describe('published npm-shrinkwrap.json (npm installs every entry, dev ones too)', () => {
  const root = path.join(import.meta.dirname, '..');
  it('prune-shrinkwrap keeps exactly the production entries and drops the rest', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mss-shrink-'));
    const copy = path.join(dir, 'npm-shrinkwrap.json');
    fs.copyFileSync(path.join(root, 'npm-shrinkwrap.json'), copy);
    const full = JSON.parse(fs.readFileSync(copy, 'utf8'));
    execFileSync(process.execPath, [path.join(root, 'scripts', 'prune-shrinkwrap.mjs'), copy], { stdio: 'pipe' });
    const pruned = JSON.parse(fs.readFileSync(copy, 'utf8'));
    const prod = Object.entries(full.packages as Record<string, { dev?: boolean }>).filter(([k, v]) => k && !v.dev);
    expect(prod.length).toBeGreaterThan(0);
    expect(Object.keys(pruned.packages).length - 1).toBe(prod.length);
    for (const [k, v] of prod) expect(pruned.packages[k]).toEqual(v);
    expect(Object.values(pruned.packages as Record<string, { dev?: boolean }>).some((v) => v.dev)).toBe(false);
    expect(pruned.packages['']).not.toHaveProperty('devDependencies');
    expect(pruned.packages[''].dependencies).toEqual(full.packages[''].dependencies);
  });
  it('npm-publish.yml prunes after the build and before npm stage publish', () => {
    const wf = fs.readFileSync(path.join(root, '.github', 'workflows', 'npm-publish.yml'), 'utf8');
    const build = wf.indexOf('npm run build');
    const prune = wf.indexOf('node scripts/prune-shrinkwrap.mjs npm-shrinkwrap.json');
    const stage = wf.indexOf('npm stage publish', prune);
    expect(build).toBeGreaterThan(0);
    expect(prune).toBeGreaterThan(build);
    expect(stage).toBeGreaterThan(prune);
    // Staged only (atlas #89 F8): a direct `npm publish` would ship without the maintainer's 2FA approval.
    expect(wf).not.toMatch(/(?<!stage )npm publish/);
  });
});

