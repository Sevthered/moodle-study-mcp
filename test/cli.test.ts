import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { runCli, type CliIo } from '../src/cli.js';
import { Service } from '../src/service.js';
import { SiteStore } from '../src/config/sites.js';
import { Limiter } from '../src/moodle/limiter.js';
import { FAKE_PRIVATE, FAKE_TOKEN, fakeLaunchUrl, startFakeMoodle, type FakeMoodle, type FakeMoodleOptions } from './fixtures/fake-moodle.js';
import { MemoryTokenStore } from './fixtures/memory-token-store.js';

let moodle: FakeMoodle | undefined;
afterEach(async () => {
  await moodle?.close();
  moodle = undefined;
});

async function setup(opts: FakeMoodleOptions = {}) {
  moodle = await startFakeMoodle(opts);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mss-cli-'));
  const tokens = new MemoryTokenStore();
  const service = new Service({ sites: new SiteStore(path.join(dir, 'sites.json')), tokens, limiterFactory: () => new Limiter(2, 0) });
  const out: string[] = [];
  const err: string[] = [];
  let answer: (printed: string) => string = () => '';
  const io: CliIo = {
    out: (l) => void out.push(l),
    err: (l) => void err.push(l),
    readHidden: async (prompt) => (out.push(prompt), answer(out.join('\n'))),
  };
  const cli = (...argv: string[]) => runCli(argv, service, io);
  expect(await cli('add-site', moodle.wwwroot)).toBe(0);
  return { tokens, out, err, cli, wwwroot: moodle.wwwroot, answerWith: (f: (printed: string) => string) => (answer = f) };
}

describe('CLI login', () => {
  it('--manual decodes the pasted app link for the printed passport', async () => {
    const t = await setup();
    t.answerWith((printed) => {
      const passport = /passport=([a-f0-9]+)/.exec(printed)![1]!;
      return fakeLaunchUrl(t.wwwroot, passport);
    });
    expect(await t.cli('login', '--manual')).toBe(0);
    expect(t.tokens.items.get(t.wwwroot)).toBe(FAKE_TOKEN);
    expect(t.out.join('\n')).toMatch(/Signed in to moodle as Alex Example/);
  });

  it('--manual rejects a link issued for another login attempt', async () => {
    const t = await setup();
    t.answerWith(() => fakeLaunchUrl(t.wwwroot, 'some-other-passport'));
    expect(await t.cli('login', '--manual')).toBe(1);
    expect(t.err.join('\n')).toMatch(/Signature check failed/);
    expect(t.tokens.items.size).toBe(0);
  });

  it('--paste verifies the token against the site before storing it', async () => {
    const t = await setup();
    t.answerWith(() => FAKE_TOKEN);
    expect(await t.cli('login', '--paste')).toBe(0);
    expect(t.tokens.items.get(t.wwwroot)).toBe(FAKE_TOKEN);
  });

  it('--paste refuses malformed input and a token the site rejects', async () => {
    const t = await setup();
    t.answerWith(() => 'not-a-token');
    expect(await t.cli('login', '--paste')).toBe(1);
    expect(t.err.join('\n')).toMatch(/not a Moodle key/);
    t.answerWith(() => 'Z'.repeat(32));
    expect(await t.cli('login', '--paste')).toBe(1);
    expect(t.err.join('\n')).toMatch(/Session expired or token rejected/);
    expect(t.tokens.items.size).toBe(0);
  });

  it('a typeoflogin=1 site has no manual login and points to --paste', async () => {
    const t = await setup({ typeoflogin: 1 });
    expect(await t.cli('login', '--manual')).toBe(1);
    expect(t.err.join('\n')).toMatch(/does not support manual login.*login --paste --site moodle/);
  });

  it('never prints the token or private token', async () => {
    const t = await setup();
    t.answerWith((printed) => fakeLaunchUrl(t.wwwroot, /passport=([a-f0-9]+)/.exec(printed)![1]!));
    await t.cli('login', '--manual');
    await t.cli('status');
    await t.cli('sites');
    const all = [...t.out, ...t.err].join('\n');
    expect(all).not.toContain(FAKE_TOKEN);
    expect(all).not.toContain(FAKE_PRIVATE);
  });
});

describe('CLI remove-site', () => {
  it('reports a keychain delete failure, keeps the site, exits non-zero (review L5)', async () => {
    const t = await setup();
    t.tokens.delete = async () => {
      throw new Error('The OS keychain did not delete the token (locked).');
    };
    expect(await t.cli('remove-site', 'moodle')).toBe(1);
    expect(t.err.join('\n')).toMatch(/did not delete.*moodle was kept/);
    expect(await t.cli('sites')).toBe(0);
    expect(t.out.join('\n')).toMatch(/moodle/);
  });
});

describe('CLI smoke --shape', () => {
  it('prints the site shape as counts only: structure, sizes and types, never names, ids or text', async () => {
    const t = await setup();
    t.answerWith(() => FAKE_TOKEN);
    expect(await t.cli('login', '--paste')).toBe(0);
    t.out.length = 0;
    const code = await t.cli('smoke', '--shape');
    expect(t.err.join('\n')).toBe('');
    expect(code).toBe(0);
    const printed = t.out.join('\n');
    const shape = JSON.parse(printed);
    expect(shape.shape).toBe(1);
    expect(shape.courses.length).toBeGreaterThan(0);
    const modules = shape.courses.flatMap((c: { sections: Array<{ modules: unknown[] }> }) => c.sections.flatMap((s) => s.modules));
    expect(modules.length).toBeGreaterThan(0);
    expect(modules.some((m: { files: unknown[] }) => m.files.length > 0)).toBe(true);
    expect(modules.some((m: { detail_len: number | null }) => typeof m.detail_len === 'number' && m.detail_len > 0)).toBe(true);
    // Nothing that names or identifies: course, module or file names, people, ids, URLs, the token.
    for (const s of ['Linear Algebra', 'ALG-1', 'Programming', 'syllabus', 'lab.pdf', 'Lab material', 'Alex', 'Fileauthor', 'student.invalid', t.wwwroot, FAKE_TOKEN, '4242', '"id"', 'http']) {
      expect(printed).not.toContain(s);
    }
    expect(printed).not.toMatch(/"[a-z_]*name"\s*:\s*"/);
    // Only Moodle core module types: a site's own plugins would point at the institution.
    const core = /^(assign|bigbluebuttonbn|book|chat|choice|data|feedback|folder|forum|glossary|h5pactivity|imscp|label|lesson|lti|page|qbank|quiz|resource|scorm|subsection|survey|url|wiki|workshop|file|content|other)$/;
    for (const m of modules as Array<{ mod: string; files: Array<{ type: string }> }>) {
      expect(m.mod).toMatch(core);
      for (const f of m.files) expect(f.type).toMatch(core);
    }
  });
});
