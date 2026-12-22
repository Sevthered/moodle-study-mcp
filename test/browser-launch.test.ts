import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { captureTokenViaBrowser } from '../src/auth/browser-login.js';

const before = process.env.MOODLE_STUDY_BROWSER;
afterEach(() => {
  if (before === undefined) delete process.env.MOODLE_STUDY_BROWSER;
  else process.env.MOODLE_STUDY_BROWSER = before;
});

/**
 * Security audit 2026-12-22, S1: Playwright starts Chrome with --no-sandbox unless told otherwise, and
 * the sign-in browser opens pages of a site that text in a course may have chosen. A stand-in program
 * records the switches it gets, so this checks the real command line and needs no Chrome.
 */
describe('sign-in browser command line (S1)', () => {
  // Windows cannot start a script as a program; the switches come from the same code there.
  it.skipIf(process.platform === 'win32')('keeps the Chrome sandbox on, for Chrome and for the Edge fallback', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mss-launch-'));
    const program = path.join(dir, 'browser.sh');
    const record = path.join(dir, 'args.txt');
    fs.writeFileSync(program, `#!/bin/sh\necho START >> '${record}'\nprintf '%s\\n' "$@" >> '${record}'\nexit 1\n`, { mode: 0o755 });
    process.env.MOODLE_STUDY_BROWSER = program;

    await expect(captureTokenViaBrowser({ wwwroot: 'https://moodle.example' })).rejects.toMatchObject({ reason: 'no-browser' });

    const starts = fs.readFileSync(record, 'utf8').split('START\n').slice(1);
    expect(starts).toHaveLength(2); // Chrome, then Edge
    for (const args of starts) {
      expect(args).toMatch(/^--user-data-dir=/m); // the record is the browser's real command line
      expect(args).not.toMatch(/^--(no-sandbox|disable-setuid-sandbox|disable-web-security|remote-debugging-port)/m);
    }
    fs.rmSync(dir, { recursive: true, force: true });
  });
});
