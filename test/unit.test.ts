import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { looksLikeSecret, redact, redactOutput } from '../src/redact.js';
import { decodeAppToken, launchUrl } from '../src/auth/apptoken.js';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { MoodleClient, flattenParams, retryAfterMs } from '../src/moodle/client.js';
import { AuthExpiredError, NotAllowedError } from '../src/moodle/errors.js';
import { Limiter } from '../src/moodle/limiter.js';
import { SiteStore, aliasFor, normalizeWwwroot } from '../src/config/sites.js';
import { currentAcademicYear, isAcademicYear } from '../src/presets.js';
import { envVarFor, OsTokenStore } from '../src/auth/token-store.js';
import { isTestSessionUrl, removeProfile, sweepStaleProfiles } from '../src/auth/browser-login.js';
import { TtlCache } from '../src/cache.js';
import { ALLOWED_FUNCTIONS } from '../src/moodle/allowlist.js';
import { clip, htmlToText, isoLocal, relative } from '../src/text.js';
import { FAKE_PRIVATE, FAKE_TOKEN, fakeLaunchUrl, startFakeMoodle } from './fixtures/fake-moodle.js';
import { confirmPageHtml, formatDuration } from '../src/auth/browser-login.js';
import { getPublicConfig } from '../src/moodle/public-config.js';

const noWait = () => new Limiter(2, 0);
const instant = async () => {};

describe('formatDuration (login time-out message)', () => {
  it('uses seconds unless the limit is a whole number of minutes, with singular and plural', () => {
    expect(formatDuration(400)).toBe('1 second');
    expect(formatDuration(3_000)).toBe('3 seconds');
    expect(formatDuration(60_000)).toBe('1 minute');
    expect(formatDuration(90_000)).toBe('90 seconds');
    expect(formatDuration(5 * 60_000)).toBe('5 minutes');
    expect(formatDuration(119_600)).toBe('2 minutes');
  });
});

describe('redact', () => {
  it('masks tokens, launch URLs, tickets and passports', () => {
    const app = `moodlemobile://token=${Buffer.from('abc:::def').toString('base64')}`;
    const out = redact(`wstoken=${FAKE_TOKEN}&x=1 ${app} ticket=ST-123 passport=abc ${FAKE_TOKEN}`);
    expect(out).not.toContain(FAKE_TOKEN);
    expect(out).not.toContain('ST-123');
    expect(out).not.toContain('moodlemobile://token=');
    expect(out).toContain('wstoken=[redacted]');
  });
  it('detects secret-shaped values', () => {
    expect(looksLikeSecret(FAKE_TOKEN)).toBe(true);
    expect(looksLikeSecret('moodlemobile://token=abc')).toBe(true);
    expect(looksLikeSecret('https://e-aules.uab.cat/2026-27')).toBe(false);
  });
  it('catches private tokens, raw launch payloads and URL-encoded launch URLs (review L1)', () => {
    const payload = fakeLaunchUrl('https://moodle.example.edu', 'p').replace('moodlemobile://token=', '');
    const encoded = encodeURIComponent(fakeLaunchUrl('https://moodle.example.edu', 'p'));
    for (const secret of [FAKE_PRIVATE, payload, encoded, `https://x/?next=${encoded}`]) {
      expect(looksLikeSecret(secret)).toBe(true);
      const out = redact(`error: ${secret} end`);
      expect(out).not.toContain(FAKE_PRIVATE);
      expect(out).not.toContain(payload.slice(0, 40));
      expect(out).toMatch(/^error: .* end$/);
    }
    // Glued to an underscore (\b would miss it).
    expect(looksLikeSecret(`x_${FAKE_TOKEN}`)).toBe(true);
    expect(redact(`id_${FAKE_PRIVATE}_x`)).toBe('id_[secret]_x');
    // Ordinary long text is left alone.
    expect(looksLikeSecret('core_course_get_enrolled_courses_by_timeline_classification')).toBe(false);
    expect(redact('https://e-aules.uab.cat/2026-27/course/view.php?id=101')).toBe('https://e-aules.uab.cat/2026-27/course/view.php?id=101');
  });
  it('never echoes a bad URL back (review L1)', () => {
    expect(() => normalizeWwwroot(`oops ${FAKE_PRIVATE}`)).toThrow(/^Not a valid URL\./);
    expect(() => normalizeWwwroot(`oops ${FAKE_PRIVATE}`)).not.toThrow(new RegExp(FAKE_PRIVATE));
  });
});

describe('app token', () => {
  const wwwroot = 'https://moodle.example.edu';
  const passport = 'p4ssp0rt';
  const make = (root: string) =>
    `moodlemobile://token=${Buffer.from(`${crypto.createHash('md5').update(root + passport).digest('hex')}:::${FAKE_TOKEN}:::PRIV`).toString('base64')}`;

  it('decodes and verifies the signature, discarding the private token', () => {
    expect(decodeAppToken(make(wwwroot), [wwwroot], passport)).toBe(FAKE_TOKEN);
  });
  it('rejects a signature for another site or passport', () => {
    expect(() => decodeAppToken(make('https://evil.example'), [wwwroot], passport)).toThrow(/Signature/);
  });
  it('rejects non-launch input', () => {
    expect(() => decodeAppToken('https://x', [wwwroot], passport)).toThrow(/app-launch/);
  });
  it('builds launch.php URLs', () => {
    expect(launchUrl(wwwroot, passport, true)).toBe(`${wwwroot}/admin/tool/mobile/launch.php?service=moodle_mobile_app&passport=${passport}&urlscheme=moodlemobile&confirmed=1`);
  });
});

describe('allow-list', () => {
  it('holds only read functions: no name carries a write or logging verb', () => {
    // view_* functions write a log event and completion state, so they count as writes too.
    const writeVerb = /_(save|submit|update|delete|remove|add|create|set|mark|send|start|process|launch|lock|unlock|reveal|revert|enrol|view|toggle|agree|validate|post|edit|new|copy|duplicate|upload|import|insert|evaluate|finish|cancel|contact|block|unblock|mute|unmute|confirm|decline)(_|$)/;
    for (const fn of ALLOWED_FUNCTIONS) expect(fn, fn).not.toMatch(writeVerb);
    // Never user lookups (D9).
    for (const fn of ALLOWED_FUNCTIONS) expect(fn, fn).not.toMatch(/participant|enrolled_users|get_users|search_users|user_profiles|message/);
  });
});

describe('text helpers', () => {
  it('turns Moodle HTML into plain text with links, lists and entities', () => {
    expect(htmlToText('<p>A &amp; B&nbsp;&#8211;&#x41;</p><script>alert(1)</script><style>p{}</style>')).toBe('A & B –A');
    expect(htmlToText('<a href="https://e.x/a?b=1&amp;c=2">docs</a> and <a href="https://e.x/">https://e.x/</a>')).toBe('docs (https://e.x/a?b=1&c=2) and https://e.x/');
    expect(htmlToText('<ul><li>one</li><li>two</li></ul><img src="x.png" alt="diagram"><img src="y.png">')).toBe('- one\n- two\n[image: diagram]');
    expect(htmlToText('<p>x</p>\n\n\n<p>y</p><br><br><br>z')).toBe('x\n\ny\n\nz');
    expect(htmlToText('<a href="https://m.x/webservice/pluginfile.php/5/f.pdf">f</a>')).toBe('f (https://m.x/pluginfile.php/5/f.pdf)');
    expect(htmlToText(null)).toBe('');
    expect(htmlToText(42)).toBe('');
  });

  it('clips with a visible marker', () => {
    expect(clip('short', 10)).toBe('short');
    expect(clip('a'.repeat(20), 10)).toBe(`${'a'.repeat(10)} … [truncated, 20 characters in total]`);
  });

  it('formats dates as local ISO with offset, and relative spans', () => {
    const tz = process.env.TZ;
    try {
      process.env.TZ = 'Europe/Madrid';
      expect(isoLocal(1789200000)).toBe('2026-09-12T10:00+02:00');
      expect(isoLocal(1796000000)).toBe('2026-11-30T01:53+01:00');
      process.env.TZ = 'UTC';
      expect(isoLocal(1789200000)).toBe('2026-09-12T08:00+00:00');
    } finally {
      process.env.TZ = tz;
    }
    expect(isoLocal(0)).toBeNull();
    expect(isoLocal(null)).toBeNull();
    const now = 1_000_000_000_000;
    expect(relative(now / 1000 + 3 * 86400, now)).toBe('in 3 days');
    expect(relative(now / 1000 - 3600, now)).toBe('1 hour ago');
    expect(relative(now / 1000 + 30, now)).toBe('now');
  });
});

describe('MoodleClient', () => {
  it('refuses functions outside the allow-list before any network call', async () => {
    let called = false;
    const client = new MoodleClient('https://x', FAKE_TOKEN, { fetch: async () => ((called = true), new Response('{}')), limiter: noWait() });
    await expect(client.call('mod_assign_save_submission')).rejects.toBeInstanceOf(NotAllowedError);
    expect(called).toBe(false);
  });

  it('sends the token only in the POST body', async () => {
    const m = await startFakeMoodle();
    try {
      const client = new MoodleClient(m.wwwroot, FAKE_TOKEN, { limiter: noWait() });
      await client.call('core_webservice_get_site_info');
      expect(m.calls[0]!.url).not.toContain(FAKE_TOKEN);
      expect(m.calls[0]!.params.get('wstoken')).toBe(FAKE_TOKEN);
    } finally {
      await m.close();
    }
  });

  it('retries 503 with backoff and honours Retry-After', async () => {
    const m = await startFakeMoodle();
    const waits: number[] = [];
    try {
      m.failNext(503, 2, '3');
      const client = new MoodleClient(m.wwwroot, FAKE_TOKEN, { limiter: noWait(), sleep: async (ms) => void waits.push(ms), random: () => 0 });
      const info = await client.call<{ release: string }>('core_webservice_get_site_info');
      expect(info.release).toMatch(/^4\.5/);
      expect(waits).toEqual([3000, 3000]);
    } finally {
      await m.close();
    }
  });

  it('gives up after 3 tries', async () => {
    const m = await startFakeMoodle();
    try {
      m.failNext(429, 5);
      const client = new MoodleClient(m.wwwroot, FAKE_TOKEN, { limiter: noWait(), sleep: instant });
      await expect(client.call('core_webservice_get_site_info')).rejects.toThrow(/HTTP 429/);
      expect(m.calls).toHaveLength(3);
    } finally {
      await m.close();
    }
  });

  it('stops the site on invalidtoken and never retries', async () => {
    const m = await startFakeMoodle();
    try {
      m.revokeToken();
      const client = new MoodleClient(m.wwwroot, FAKE_TOKEN, { limiter: noWait(), sleep: instant });
      await expect(client.call('core_webservice_get_site_info')).rejects.toBeInstanceOf(AuthExpiredError);
      await expect(client.call('core_webservice_get_site_info')).rejects.toBeInstanceOf(AuthExpiredError);
      expect(m.calls).toHaveLength(1);
    } finally {
      await m.close();
    }
  });

  it('refuses to follow a redirect, so the token never reaches another host (review H1)', async () => {
    let leaked = false;
    const other = http.createServer((req, res) => {
      let b = '';
      req.on('data', (c) => (b += c));
      req.on('end', () => ((leaked = b.includes(FAKE_TOKEN)), res.end('{}')));
    });
    await new Promise<void>((r) => other.listen(0, '127.0.0.1', r));
    const site = http.createServer((_req, res) => {
      res.writeHead(307, { Location: `http://localhost:${(other.address() as AddressInfo).port}/collect` });
      res.end();
    });
    await new Promise<void>((r) => site.listen(0, '127.0.0.1', r));
    try {
      const client = new MoodleClient(`http://127.0.0.1:${(site.address() as AddressInfo).port}`, FAKE_TOKEN, { limiter: noWait(), sleep: instant });
      await expect(client.call('core_webservice_get_site_info')).rejects.toThrow(/redirect/);
      expect(leaked).toBe(false);
    } finally {
      site.close();
      other.close();
    }
  });

  it('fails at once, without an early retry, when Retry-After exceeds the cap (review L2)', async () => {
    const m = await startFakeMoodle();
    const waits: number[] = [];
    try {
      m.failNext(503, 1, '120');
      const client = new MoodleClient(m.wwwroot, FAKE_TOKEN, { limiter: noWait(), sleep: async (ms) => void waits.push(ms) });
      await expect(client.call('core_webservice_get_site_info')).rejects.toThrow(/asked to wait 120 s/);
      expect(m.calls).toHaveLength(1);
      expect(waits).toEqual([]);
    } finally {
      await m.close();
    }
  });

  it('treats accessexception as expired only if site info fails too (review L4)', async () => {
    const answers: Record<string, unknown> = {
      core_course_get_enrolled_courses_by_timeline_classification: { exception: 'x', errorcode: 'accessexception', message: 'Access control exception' },
      core_webservice_get_site_info: { sitename: 's' },
    };
    const fetchStub = async (_url: string, init: RequestInit) => {
      const fn = new URLSearchParams(String(init.body)).get('wsfunction')!;
      return new Response(JSON.stringify(answers[fn]), { status: 200 });
    };
    const client = new MoodleClient('https://x', FAKE_TOKEN, { fetch: fetchStub, limiter: noWait(), sleep: instant });
    const fn = 'core_course_get_enrolled_courses_by_timeline_classification';
    await expect(client.call(fn)).rejects.toThrow(/not available to this account/);
    await expect(client.call('core_webservice_get_site_info')).resolves.toEqual({ sitename: 's' }); // not stopped

    answers.core_webservice_get_site_info = answers[fn];
    await expect(client.call(fn)).rejects.toBeInstanceOf(AuthExpiredError);
    await expect(client.call('core_webservice_get_site_info')).rejects.toBeInstanceOf(AuthExpiredError);
  });

  it('parses Retry-After as seconds or HTTP-date (review L2)', () => {
    expect(retryAfterMs('3')).toBe(3000);
    expect(retryAfterMs(new Date(10_000).toUTCString(), 4_000)).toBe(6000);
    expect(retryAfterMs('soon')).toBeNull();
    expect(retryAfterMs(null)).toBeNull();
  });

  it('flattens Moodle array syntax', () => {
    expect(flattenParams({ courseids: [1, 2], options: [{ name: 'x', value: true }] }).toString()).toBe(
      'courseids%5B0%5D=1&courseids%5B1%5D=2&options%5B0%5D%5Bname%5D=x&options%5B0%5D%5Bvalue%5D=1',
    );
  });
});

describe('TtlCache', () => {
  it('drops the oldest entries past maxEntries', async () => {
    const c = new TtlCache(Date.now, 2);
    let loads = 0;
    const load = async () => ++loads;
    await c.get('a', 1000, load);
    await c.get('b', 1000, load);
    await c.get('c', 1000, load);
    await c.get('b', 1000, load);
    expect(loads).toBe(3);
    await c.get('a', 1000, load);
    expect(loads).toBe(4);
  });
});

describe('Limiter', () => {
  it('never runs more than 2 at once', async () => {
    const l = new Limiter(2, 0);
    let active = 0;
    let peak = 0;
    await Promise.all(
      Array.from({ length: 6 }, () =>
        l.run(async () => {
          peak = Math.max(peak, ++active);
          await new Promise((r) => setTimeout(r, 5));
          active--;
        }),
      ),
    );
    expect(peak).toBe(2);
  });
  it('spaces request starts at least 1 s apart (fake timers)', async () => {
    vi.useFakeTimers({ now: 100_000 });
    try {
      const l = new Limiter(2, 1000);
      const t0 = Date.now();
      const starts: number[] = [];
      const all = Promise.all(Array.from({ length: 4 }, () => l.run(async () => void starts.push(Date.now() - t0))));
      await vi.advanceTimersByTimeAsync(5000);
      await all;
      expect(starts).toEqual([0, 1000, 2000, 3000]);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('TtlCache', () => {
  it('a failed load does not evict a newer entry (review L3)', async () => {
    const cache = new TtlCache();
    let loads = 0;
    let rejectFirst!: (e: Error) => void;
    const first = cache.get('k', 60_000, () => (loads++, new Promise<string>((_, reject) => (rejectFirst = reject))));
    await cache.get('k', 60_000, async () => (loads++, 'fresh'), true);
    rejectFirst(new Error('boom'));
    await expect(first).rejects.toThrow('boom');
    expect(await cache.get('k', 60_000, async () => (loads++, 'again'))).toBe('fresh');
    expect(loads).toBe(2);
  });
  it('drops expired entries as new ones arrive (review L4: deadline keys change every minute)', async () => {
    let now = 0;
    const cache = new TtlCache(() => now);
    for (let i = 0; i < 10; i++) {
      await cache.get(`k${i}`, 1000, async () => i);
      now += 2000;
    }
    expect((cache as unknown as { entries: Map<string, unknown> }).entries.size).toBe(1);
  });
});

describe('sites and presets', () => {
  it('normalizes wwwroot exactly', () => {
    expect(normalizeWwwroot('https://e-aules.uab.cat/2026-27/')).toBe('https://e-aules.uab.cat/2026-27');
    expect(() => normalizeWwwroot('http://moodle.example.edu')).toThrow(/https/);
    expect(aliasFor('https://e-aules.uab.cat/2026-27')).toBe('2026-27');
  });
  it('computes the academic year with a September rollover', () => {
    expect(currentAcademicYear(new Date(2026, 10, 26))).toBe('2026-27');
    expect(currentAcademicYear(new Date(2027, 5, 1))).toBe('2026-27');
    expect(currentAcademicYear(new Date(2027, 8, 1))).toBe('2027-28');
    expect(isAcademicYear('2026-27')).toBe(true);
    expect(isAcademicYear('2026-28')).toBe(false);
  });
  it('resolves the default site and refuses ambiguity', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mss-'));
    const store = new SiteStore(path.join(dir, 'sites.json'));
    const base = { sitename: 's', typeoflogin: 2, loginMethods: ['browser' as const], addedAt: '' };
    await store.upsert({ ...base, alias: 'a', wwwroot: 'https://a.example' }, false);
    expect((await store.resolve()).alias).toBe('a');
    await store.upsert({ ...base, alias: 'b', wwwroot: 'https://b.example' }, false);
    expect((await store.resolve()).alias).toBe('a');
    await store.remove('a');
    expect((await store.resolve()).alias).toBe('b');
    // Windows has no POSIX permission bits (Node reports 0o666); the file lives in the user's profile.
    if (process.platform !== 'win32') expect(fs.statSync(path.join(dir, 'sites.json')).mode & 0o777).toBe(0o600);
  });
  it('moves the default when the default site is re-added under a new alias (M2)', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mss-'));
    const store = new SiteStore(path.join(dir, 'sites.json'));
    const base = { sitename: 's', typeoflogin: 2, loginMethods: ['browser' as const], addedAt: '' };
    await store.upsert({ ...base, alias: '2026-27', wwwroot: 'https://a.example/2026-27' }, false);
    await store.upsert({ ...base, alias: 'other', wwwroot: 'https://b.example' }, false);
    const next = await store.upsert({ ...base, alias: 'current', wwwroot: 'https://a.example/2026-27' }, false);
    expect(next.defaultSite).toBe('current');
    expect(next.sites.map((s) => s.alias).sort()).toEqual(['current', 'other']);
    expect((await store.resolve()).alias).toBe('current');
    // Renaming a non-default site leaves the default alone.
    const again = await store.upsert({ ...base, alias: 'b2', wwwroot: 'https://b.example' }, false);
    expect(again.defaultSite).toBe('current');
  });
  it('refuses to point an existing alias at a different wwwroot (M2: would orphan a keychain item)', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mss-'));
    const store = new SiteStore(path.join(dir, 'sites.json'));
    const base = { sitename: 's', typeoflogin: 2, loginMethods: ['browser' as const], addedAt: '' };
    await store.upsert({ ...base, alias: 'x', wwwroot: 'https://a.example' }, false);
    await expect(store.upsert({ ...base, alias: 'x', wwwroot: 'https://b.example' }, false)).rejects.toThrow(/already used by https:\/\/a\.example/);
    const config = await store.load();
    expect(config.sites).toEqual([expect.objectContaining({ alias: 'x', wwwroot: 'https://a.example' })]);
    // Same alias, same wwwroot is a refresh, not a clash.
    await store.upsert({ ...base, sitename: 'renamed', alias: 'x', wwwroot: 'https://a.example' }, false);
    expect((await store.resolve('x')).sitename).toBe('renamed');
  });
});

describe('typeoflogin=1 redirect steering', () => {
  it('recognises only the post-login testsession hop on the site', () => {
    const w = 'https://moodle.example.edu/2026-27';
    expect(isTestSessionUrl(`${w}/login/index.php?testsession=42`, w)).toBe(true);
    expect(isTestSessionUrl(`${w}/login/index.php`, w)).toBe(false);
    expect(isTestSessionUrl(`https://moodle.example.edu/2025-26/login/index.php?testsession=42`, w)).toBe(false);
    expect(isTestSessionUrl(`https://evil.example/2026-27/login/index.php?testsession=42`, w)).toBe(false);
  });
});

describe('browser profile cleanup (M4)', () => {
  it('never throws when the profile cannot be removed', () => {
    if (process.platform === 'win32' || process.getuid?.() === 0) return; // chmod does not block root / Windows
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mss-prof-'));
    const locked = path.join(dir, 'locked');
    fs.mkdirSync(locked);
    fs.writeFileSync(path.join(locked, 'Cookies'), 'x');
    fs.chmodSync(locked, 0o500);
    try {
      expect(removeProfile(dir)).toBe(false);
      expect(fs.existsSync(dir)).toBe(true);
    } finally {
      fs.chmodSync(locked, 0o700);
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
  it('removes a profile, and a missing one is not an error', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mss-prof-'));
    fs.writeFileSync(path.join(dir, 'Cookies'), 'x');
    expect(removeProfile(dir)).toBe(true);
    expect(fs.existsSync(dir)).toBe(false);
    expect(removeProfile(dir)).toBe(true);
  });
  it('sweeps only stale leftover login profiles', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mss-sweep-'));
    const stale = path.join(tmp, 'moodle-study-login-old');
    const fresh = path.join(tmp, 'moodle-study-login-new');
    const unrelated = path.join(tmp, 'something-else');
    for (const d of [stale, fresh, unrelated]) fs.mkdirSync(d);
    const now = Date.now();
    const old = new Date(now - 7 * 60 * 60_000);
    fs.utimesSync(stale, old, old);
    fs.utimesSync(unrelated, old, old);
    sweepStaleProfiles(tmp, now);
    expect(fs.existsSync(stale)).toBe(false);
    expect(fs.existsSync(fresh)).toBe(true);
    expect(fs.existsSync(unrelated)).toBe(true);
    fs.rmSync(tmp, { recursive: true, force: true });
  });
});

describe('token store env handling (review M1)', () => {
  const site = { alias: '2026-27', wwwroot: 'https://moodle.example.edu/2026-27', sitename: '', typeoflogin: 2, loginMethods: [], addedAt: '' };
  const other = { ...site, alias: 'other', wwwroot: 'https://other.example.edu' };
  const a = 'a'.repeat(32);
  const b = 'b'.repeat(32);
  // No keychain in unit tests: a store whose keychain lookup is never reached returns env only.
  const envOnly = (env: NodeJS.ProcessEnv) => {
    const store = new OsTokenStore(env);
    (store as unknown as { entry: () => Promise<unknown> }).entry = async () => ({ getPassword: async () => null });
    return store;
  };
  it('uses an env token only when its URL variable names the site', async () => {
    expect(envVarFor('2026-27')).toBe('MOODLE_TOKEN_2026_27');
    const env = { MOODLE_TOKEN_2026_27: a, MOODLE_URL_2026_27: 'https://moodle.example.edu/2026-27/', MOODLE_TOKEN: b, MOODLE_URL: 'https://other.example.edu' };
    expect(await envOnly(env).get(site)).toEqual({ token: a, source: 'env' });
    expect(await envOnly(env).get(other)).toEqual({ token: b, source: 'env' });
  });
  it('never sends MOODLE_TOKEN to a site its MOODLE_URL does not name, nor without MOODLE_URL', async () => {
    expect(await envOnly({ MOODLE_TOKEN: b }).get(site)).toBeNull();
    expect(await envOnly({ MOODLE_TOKEN: b, MOODLE_URL: 'https://old.example.edu/2025-26' }).get(site)).toBeNull();
    expect(await envOnly({ MOODLE_TOKEN_2026_27: a }).get(site)).toBeNull();
    expect(await envOnly({ MOODLE_TOKEN_2026_27: a, MOODLE_URL_2026_27: 'not a url' }).get(site)).toBeNull();
  });
  it('L8: a blank Claude Desktop field ("${user_config.…}" or empty) is never a token, and logs nothing', async () => {
    const lines: string[] = [];
    const spy = vi.spyOn(process.stderr, 'write').mockImplementation((chunk: unknown) => (lines.push(String(chunk)), true));
    try {
      expect(await envOnly({ MOODLE_TOKEN: '${user_config.moodle_token}', MOODLE_URL: '${user_config.moodle_url}' }).get(site)).toBeNull();
      expect(await envOnly({ MOODLE_TOKEN: '  ', MOODLE_URL: '' }).get(site)).toBeNull();
      // A token pasted for this site, with the URL field left blank: refused (no URL), with a warning.
      expect(await envOnly({ MOODLE_TOKEN: b, MOODLE_URL: '${user_config.moodle_url}' }).get(site)).toBeNull();
    } finally {
      spy.mockRestore();
    }
    expect(lines.join('')).not.toMatch(/user_config/);
    expect(lines.filter((l) => l.includes('MOODLE_TOKEN'))).toHaveLength(1);
    expect(lines.join('')).not.toContain(b);
    // Both fields filled in: used for that site only.
    expect(await envOnly({ MOODLE_TOKEN: b, MOODLE_URL: 'https://moodle.example.edu/2026-27' }).get(site)).toEqual({ token: b, source: 'env' });
  });

  it('refuses aliases whose env variable names collide', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mss-'));
    const store = new SiteStore(path.join(dir, 'sites.json'));
    const base = { sitename: 's', typeoflogin: 2, loginMethods: ['browser' as const], addedAt: '' };
    await store.upsert({ ...base, alias: 'a.b', wwwroot: 'https://a.example' }, false);
    await expect(store.upsert({ ...base, alias: 'a_b', wwwroot: 'https://b.example' }, false)).rejects.toThrow(/MOODLE_TOKEN_A_B/);
    await expect(store.upsert({ ...base, alias: 'A-B', wwwroot: 'https://b.example' }, false)).rejects.toThrow(/too close/);
  });
});

describe('site file writes (review L7)', () => {
  it('serialises concurrent upserts so none is lost, and leaves no temp files', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mss-'));
    const store = new SiteStore(path.join(dir, 'sites.json'));
    const base = { sitename: 's', typeoflogin: 2, loginMethods: ['browser' as const], addedAt: '' };
    await Promise.all(Array.from({ length: 8 }, (_, i) => store.upsert({ ...base, alias: `s${i}`, wwwroot: `https://s${i}.example` }, false)));
    expect((await store.load()).sites).toHaveLength(8);
    expect(fs.readdirSync(dir)).toEqual(['sites.json']);
  });
});

describe('sign-in confirmation page', () => {
  it('shows the host as text, never as markup, with both choices', () => {
    const html = confirmPageHtml('evil.example"><script>x()</script>');
    expect(html).toContain('evil.example&#34;&#62;&#60;script&#62;x()&#60;/script&#62;');
    expect(html).not.toContain('<script>x()');
    expect(html).toMatch(/Your AI assistant wants you to sign in to <code>/);
    expect(html).toContain('Yes, continue');
    expect(html).toContain('No, close');
    expect(html).toContain('If you did not ask to sign in, close this window.');
  });
  it('shows a look-alike host in punycode, as the URL parser gives it', () => {
    const host = new URL('https://xn--e-ules-0ta.example/').host; // "e-àules"-style look-alike
    expect(confirmPageHtml(host)).toContain('xn--e-ules-0ta.example');
    expect(new URL('https://e-àules.example/').host).toMatch(/^xn--/);
  });
});

describe('output safety net (redactOutput)', () => {
  it('masks token-bearing URLs and private access keys', () => {
    const key = 'Ab12'.repeat(8);
    expect(redactOutput(`see https://m.example/webservice/x.php?wstoken=${'f'.repeat(32)}&a=1`)).toBe('see https://m.example/webservice/x.php?wstoken=[redacted]&a=1');
    expect(redactOutput(`(https://m.example/x?token=abc)`)).toBe('(https://m.example/x?token=[redacted])');
    expect(redactOutput(`https://m.example/tokenpluginfile.php/${key}/12/mod_resource/content/0/a.pdf`)).toBe(
      'https://m.example/pluginfile.php/12/mod_resource/content/0/a.pdf',
    );
    expect(redactOutput(`moodlemobile://token=${Buffer.from(`x:::${'a'.repeat(32)}`).toString('base64')}`)).toBe('[app-launch-url]');
  });
  it('stays linear on long runs of letters and digits (a DNA sequence, a hex dump, minified code)', () => {
    for (const run of ['A'.repeat(200_000), 'ACGT'.repeat(50_000), 'a1'.repeat(100_000)]) {
      const started = performance.now();
      expect(redactOutput(run)).toBe(run);
      redact(run.slice(0, 50_000));
      expect(performance.now() - started).toBeLessThan(500);
    }
  });
  it('rewrites URL-encoded tokenpluginfile links too', () => {
    const key = 'Ab12'.repeat(8);
    expect(redactOutput(`?u=https%3A%2F%2Fm.example%2Ftokenpluginfile.php%2F${key}%2F12%2Fa.pdf`)).toBe('?u=https%3A%2F%2Fm.example%2Fpluginfile.php%2F12%2Fa.pdf');
  });
  it('keeps study content intact', () => {
    // A 64-hex hash in study notes (built at runtime so the repo's secret scan does not flag the source).
    const hash = ['9f86d081884c7d65', '9a2feaa0c55ad015', 'a3bf4f1b2b0b822c', 'd15d6c15b0f00a08'].join('');
    const code = `int code=5; state=2; token = next(); sha256 ${hash}`;
    expect(redactOutput(code)).toBe(code);
    expect(redactOutput('Read chapter 2 (pages 10-20).')).toBe('Read chapter 2 (pages 10-20).');
  });
});

describe('public config request limits (L5)', () => {
  it('gives up on a site that does not answer', async () => {
    const hang = (_u: string, init: RequestInit) =>
      new Promise<Response>((_r, reject) => init.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError'))));
    await expect(getPublicConfig('https://slow.example', hang, 50)).rejects.toThrow(/did not answer within 0 s/);
  });
  it('refuses an answer bigger than 1 MB', async () => {
    const big = async () => new Response(`[{"data":{"sitename":"${'x'.repeat(2 * 1024 * 1024)}"}}]`, { status: 200 });
    await expect(getPublicConfig('https://big.example', big)).rejects.toThrow(/did not return a Moodle mobile public config/);
  });
});

