import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Client } from '@modelcontextprotocol/client';
import { InMemoryTransport } from '@modelcontextprotocol/server';
import { createServer } from '../src/server.js';
import { Service } from '../src/service.js';
import { SiteStore } from '../src/config/sites.js';
import { Limiter } from '../src/moodle/limiter.js';
import { MoodleClient, pluginfileUrl } from '../src/moodle/client.js';
import { FileTooLargeError, HttpError } from '../src/moodle/errors.js';
import { downloadSettings, envSetting } from '../src/files/settings.js';
import fsp from 'node:fs/promises';
import { vi } from 'vitest';
import { sanitiseRelative, sanitiseSegment } from '../src/files/save.js';
import { FAKE_TOKEN, fileBytes, startFakeMoodle, type FakeMoodle } from './fixtures/fake-moodle.js';
import { MemoryTokenStore } from './fixtures/memory-token-store.js';

type Result = { content?: Array<{ type: string; text?: string }>; isError?: boolean };

let moodle: FakeMoodle;
let client: Client;
let downloads: string;
let service: Service;
const saved = { dir: process.env.MOODLE_DOWNLOAD_DIR, max: process.env.MOODLE_MAX_DOWNLOAD_MB };

const call = (name: string, args: Record<string, unknown> = {}) => client.callTool({ name, arguments: args }) as Promise<Result>;
const text = (r: Result) => (r.content ?? []).map((c) => c.text ?? '').join('\n');
const ok = async (name: string, args: Record<string, unknown> = {}) => {
  const r = await call(name, args);
  expect(r.isError, `${name}: ${text(r)}`).toBeFalsy();
  expect('structuredContent' in r, name).toBe(false);
  return r;
};
const fails = async (name: string, args: Record<string, unknown>, pattern: RegExp) => {
  const r = await call(name, args);
  expect(r.isError, text(r)).toBe(true);
  expect(text(r)).toMatch(pattern);
  return r;
};
const fileCalls = () => moodle.calls.filter((c) => c.fn === 'pluginfile');

beforeEach(async () => {
  moodle = await startFakeMoodle();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mss-files-'));
  downloads = path.join(dir, 'downloads');
  fs.mkdirSync(downloads);
  process.env.MOODLE_DOWNLOAD_DIR = downloads;
  delete process.env.MOODLE_MAX_DOWNLOAD_MB;
  service = new Service({
    sites: new SiteStore(path.join(dir, 'sites.json')),
    tokens: new MemoryTokenStore(),
    limiterFactory: () => new Limiter(2, 0),
    allowHttp: true,
    browserLogin: async () => FAKE_TOKEN,
  });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await createServer(service).connect(a);
  client = new Client({ name: 'test', version: '0' });
  await client.connect(b);
  await call('add_site', { url: moodle.wwwroot });
  await call('login');
});
afterEach(async () => {
  await client.close();
  await moodle.close();
  for (const [k, v] of [['MOODLE_DOWNLOAD_DIR', saved.dir], ['MOODLE_MAX_DOWNLOAD_MB', saved.max]] as const) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
});

describe('file listings', () => {
  it('list real files only (no virtual page/chapter HTML, no book structure), with folder sub-paths and areas', async () => {
    // File names per section of get_course_item's text.
    const files = (r: Result, heading: string) => {
      const part = text(r).split(heading)[1]?.split('\n\n')[0] ?? '';
      return [...part.matchAll(/^- file: (.+?) \d+(?:\.\d)? (?:KB|MB)/gm)].map((m) => m[1]);
    };
    const folder = await ok('get_course_item', { cmid: 507 });
    expect(files(folder, '## Files (area "content")')).toContain('week1/lab.pdf');
    expect(text(folder)).toContain('## Files (area "content")');
    expect(text(folder)).toContain('download_file');

    const page = await ok('get_course_item', { cmid: 505 });
    expect(files(page, '## Files (area "content")')).toEqual(['figure.png']);

    const book = await ok('get_course_item', { cmid: 508 });
    expect(files(book, '## Files (area "content")')).toEqual(['11/diagram.png']);

    const resource = await ok('get_course_item', { cmid: 502 });
    expect(files(resource, '## Files attached to the description (area "intro")')).toEqual(['notes.pdf']);
    expect(text(resource)).toContain('## Files attached to the description (area "intro")');

    const assign = await ok('get_course_item', { cmid: 503 });
    expect(files(assign, '## Files attached to the description (area "intro")')).toEqual(['sheet1.pdf']);
  });

  it('get_submission_status shows the cmid (even when asked by assignment id) and file areas', async () => {
    const r = await ok('get_submission_status', { assignment_id: 9001 });
    expect(text(r)).toContain('[cmid 503]');
    expect(text(r)).toContain('(area "submission")');
    expect(text(r)).toContain('(area "feedback")');
  });
});

describe('download_file', () => {
  it('saves into <dir>/<course>/<sub-path>, byte for byte, with Moodle\'s mtime; POST with the token in the body only', async () => {
    const r = await ok('download_file', { files: [{ cmid: 507, file: 'week1/lab.pdf' }] });
    // The native resolver, as save.ts uses (fs.promises.realpath): it expands Windows 8.3 short names
    // such as RUNNER~1 on GitHub's runners, which fs.realpathSync keeps.
    const target = path.join(fs.realpathSync.native(downloads), 'ALG-1', 'week1', 'lab.pdf');
    expect(text(r)).toContain(target);
    expect(text(r)).toContain('drag it into the chat');
    expect('structuredContent' in r).toBe(false);
    expect(fs.readFileSync(target).equals(fileBytes('8/mod_folder/content/0/week1/lab.pdf', 5000))).toBe(true);
    expect(Math.round(fs.statSync(target).mtimeMs / 1000)).toBe(1788220800);
    // No part files left behind.
    expect(fs.readdirSync(path.dirname(target))).toEqual(['lab.pdf']);

    const [c] = fileCalls();
    expect(c!.params.get('token')).toBe(FAKE_TOKEN);
    expect(c!.url).not.toContain('token');
    expect(c!.url).toContain('forcedownload=1');
    expect(text(r)).not.toContain('pluginfile');
  });

  it('a second call reports the existing copy without downloading again', async () => {
    await ok('download_file', { files: [{ cmid: 507, file: 'week1/lab.pdf' }] });
    const again = await ok('download_file', { files: [{ cmid: 507, file: 'week1/lab.pdf' }] });
    expect(text(again)).toMatch(/^_Data from Moodle below[^\n]*\nAlready downloaded/);
    expect(fileCalls()).toHaveLength(1);
  });

  it('never overwrites a different file with the same name: saves "name (1).ext"', async () => {
    const dir = path.join(downloads, 'ALG-1');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'syllabus.pdf'), 'my own notes');
    const r = await ok('download_file', { files: [{ cmid: 502, file: 'syllabus.pdf' }] });
    expect(text(r)).toContain('syllabus (1).pdf');
    expect(fs.readFileSync(path.join(dir, 'syllabus.pdf'), 'utf8')).toBe('my own notes');
    expect(fs.statSync(path.join(dir, 'syllabus (1).pdf')).size).toBe(204800);
  });

  it('serves every area: intro (resource and assignment), submission and feedback', async () => {
    await ok('download_file', { files: [{ cmid: 502, file: 'notes.pdf', area: 'intro' }] });
    await ok('download_file', { files: [{ cmid: 503, file: 'sheet1.pdf', area: 'intro' }] });
    await ok('download_file', { files: [{ cmid: 503, file: 'answers.pdf', area: 'submission' }] });
    await ok('download_file', { files: [{ cmid: 503, file: 'marked.pdf', area: 'feedback' }] });
    expect(fs.readdirSync(path.join(downloads, 'ALG-1')).sort()).toEqual(['answers.pdf', 'marked.pdf', 'notes.pdf', 'sheet1.pdf']);
  });

  it('matches a file name whatever its Unicode form (Moodle NFD, client NFC)', async () => {
    const nfc = 'programació.txt'.normalize('NFC');
    const r = await ok('download_file', { files: [{ cmid: 507, file: nfc }] });
    expect(text(r)).toContain(nfc);
    expect(fs.existsSync(path.join(downloads, 'ALG-1', nfc))).toBe(true);
    await ok('download_file', { files: [{ cmid: 507, file: nfc.normalize('NFD') }] });
  });

  it('after a course listing, each download costs one Moodle request: the file itself (D23)', async () => {
    await ok('get_course_contents', { course: 101, include_files: true });
    await ok('download_file', { files: [{ cmid: 507, file: 'CON.txt' }] }); // first download also reads site info, once per session
    const before = moodle.calls.length;
    await ok('download_file', { files: [{ cmid: 507, file: 'week1/lab.pdf' }] });
    await ok('download_file', { files: [{ cmid: 507, file: 'programació.txt' }] });
    await ok('download_file', { files: [{ cmid: 502, file: 'syllabus.pdf' }] });
    expect(moodle.calls.slice(before).map((c) => c.fn)).toEqual(['pluginfile', 'pluginfile', 'pluginfile']);
  });

  it('without a listing first, one course fetch serves every file of that course (D23)', async () => {
    const before = moodle.calls.length;
    await ok('download_file', { files: [{ cmid: 507, file: 'week1/lab.pdf' }] });
    await ok('download_file', { files: [{ cmid: 502, file: 'syllabus.pdf' }] });
    const fns = moodle.calls.slice(before).map((c) => c.fn);
    expect(fns.filter((f) => f === 'core_course_get_contents')).toHaveLength(1);
    expect(fns.filter((f) => f === 'core_course_get_course_module')).toHaveLength(1);
    expect(fns.filter((f) => f === 'pluginfile')).toHaveLength(2);
  });

  it('saves several files in one call, one line each; a failed file does not stop the others (D23)', async () => {
    await ok('download_file', { files: [{ cmid: 507, file: 'CON.txt' }] });
    const r = await ok('download_file', {
      files: [{ cmid: 507, file: 'week1/lab.pdf' }, { cmid: 507, file: 'CON.txt' }, { cmid: 507, file: 'nope.pdf' }, { cmid: 502, file: 'notes.pdf', area: 'intro' }],
    });
    const t = text(r);
    expect(t).toMatch(/^3 of 4 file\(s\) saved or already there; 1 not saved:/);
    expect(t).toContain('- Saved "week1/lab.pdf"');
    expect(t).toContain('- Already downloaded: "CON.txt"');
    expect(t).toMatch(/- "nope\.pdf" \(cmid 507\): No file named "nope\.pdf"/);
    expect(t).toContain('- Saved "notes.pdf"');
    expect(fs.existsSync(path.join(downloads, 'ALG-1', 'week1', 'lab.pdf'))).toBe(true);
  });

  it('a call where every file fails is an error; more than 10 files or a secret-shaped name is refused (D23)', async () => {
    const none = await call('download_file', { files: [{ cmid: 507, file: 'nope.pdf' }, { cmid: 507, file: 'cloud.pdf' }] });
    expect(none.isError).toBe(true);
    expect(text(none)).toMatch(/^No file saved\./);
    const eleven = await call('download_file', { files: Array.from({ length: 11 }, () => ({ cmid: 507, file: 'CON.txt' })) });
    expect(eleven.isError).toBe(true);
    const secret = await call('download_file', { files: [{ cmid: 507, file: 'CON.txt' }, { cmid: 507, file: '0123456789abcdef0123456789abcdef' }] });
    expect(secret.isError).toBe(true);
    expect(text(secret)).toMatch(/looks like a Moodle token/);
  });

  it('per-call cap: a listed size over what the call may still save is refused before any file request (review #2)', async () => {
    const before = moodle.calls.length;
    await expect(service.downloadFile(undefined, { cmid: 502, file: 'syllabus.pdf', area: 'content' }, undefined, 100_000)).rejects.toThrow(/more than this call may still save/);
    expect(moodle.calls.slice(before).some((c) => c.fn === 'pluginfile')).toBe(false);
    const ok2 = await service.downloadFile(undefined, { cmid: 502, file: 'syllabus.pdf', area: 'content' }, undefined, 204_800);
    expect(ok2.bytes).toBe(204800);
  });

  it('a cancelled multi-file call stops before the next file (review #3)', async () => {
    const controller = new AbortController();
    controller.abort();
    const before = moodle.calls.length;
    await expect(service.downloadFile(undefined, { cmid: 507, file: 'CON.txt', area: 'content' }, controller.signal)).rejects.toThrow();
    // The tool loop checks the signal first; here the service still refuses to fetch with an aborted signal.
    expect(moodle.calls.slice(before).filter((c) => c.fn === 'pluginfile')).toHaveLength(0);
  });

  it('a module listed but closed to the student says so, not "No file named" (review #4)', async () => {
    await ok('get_course_contents', { course: 101, include_files: true });
    await fails('download_file', { files: [{ cmid: 504, file: 'quiz.pdf' }] }, /not available to this account.*listed but not open/);
  });

  it('sanitises reserved names (CON.txt → _CON.txt)', async () => {
    await ok('download_file', { files: [{ cmid: 507, file: 'CON.txt' }] });
    expect(fs.existsSync(path.join(downloads, 'ALG-1', '_CON.txt'))).toBe(true);
  });

  it('refuses before any request: external, too large, foreign origin, non-web-service path, unknown name, wrong area', async () => {
    await fails('download_file', { files: [{ cmid: 507, file: 'cloud.pdf' }] }, /external repository/);
    await fails('download_file', { files: [{ cmid: 507, file: 'huge.zip' }] }, /600\.0 MB, over the 100 MB limit/);
    await fails('download_file', { files: [{ cmid: 507, file: 'elsewhere.pdf' }] }, /not served by this Moodle site/);
    await fails('download_file', { files: [{ cmid: 507, file: 'notws.pdf' }] }, /not served by this Moodle site/);
    await fails('download_file', { files: [{ cmid: 507, file: 'nope.pdf' }] }, /No file named "nope.pdf".*"week1\/lab.pdf"/);
    await fails('download_file', { files: [{ cmid: 505, file: 'index.html' }] }, /No file named "index.html"/);
    await fails('download_file', { files: [{ cmid: 502, file: 'syllabus.pdf', area: 'submission' }] }, /not an assignment/);
    await fails('download_file', { files: [{ cmid: 508, file: 'structure' }] }, /No file named "structure"/);
    expect(fileCalls()).toHaveLength(0);
  });

  it('honours a lower size limit from the settings', async () => {
    process.env.MOODLE_MAX_DOWNLOAD_MB = '${user_config.max_download_mb}';
    await ok('download_file', { files: [{ cmid: 502, file: 'syllabus.pdf' }] });
    process.env.MOODLE_MAX_DOWNLOAD_MB = '0.1';
    // Clamped to the 1 MB minimum: a 1.2 KB file still fits.
    await ok('download_file', { files: [{ cmid: 502, file: 'notes.pdf', area: 'intro' }] });
  });

  it('a user-chosen folder must exist; it is never created', async () => {
    process.env.MOODLE_DOWNLOAD_DIR = path.join(downloads, 'missing');
    await fails('download_file', { files: [{ cmid: 507, file: 'week1/lab.pdf' }] }, /does not exist/);
    expect(fs.existsSync(path.join(downloads, 'missing'))).toBe(false);
  });

  it('refuses on a site that disables app downloads (downloadfiles = 0), before any file request', async () => {
    const off = await startFakeMoodle({ noDownloads: true });
    try {
      await ok('add_site', { url: off.wwwroot, alias: 'off' });
      await ok('login', { site: 'off' });
      await fails('download_file', { site: 'off', files: [{ cmid: 507, file: 'week1/lab.pdf' }] }, /does not allow downloading files/);
      expect(off.calls.filter((c) => c.fn === 'pluginfile')).toHaveLength(0);
    } finally {
      await off.close();
    }
  });

  it('retries a 5xx on a download, then saves', async () => {
    moodle.failNextFile(503, 1);
    await ok('download_file', { files: [{ cmid: 507, file: 'week1/lab.pdf' }] });
    expect(fileCalls()).toHaveLength(2);
    expect(fs.statSync(path.join(downloads, 'ALG-1', 'week1', 'lab.pdf')).size).toBe(5000);
  });

  it('without hard links (exFAT, some shares) it copies exclusively: still never overwrites', async () => {
    const dir = path.join(downloads, 'ALG-1');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'syllabus.pdf'), 'my own notes');
    const link = vi.spyOn(fsp, 'link').mockRejectedValue(Object.assign(new Error('cross-device'), { code: 'EXDEV' }));
    try {
      const r = await ok('download_file', { files: [{ cmid: 502, file: 'syllabus.pdf' }] });
      expect(text(r)).toContain('syllabus (1).pdf');
    } finally {
      link.mockRestore();
    }
    expect(fs.readFileSync(path.join(dir, 'syllabus.pdf'), 'utf8')).toBe('my own notes');
    expect(fs.statSync(path.join(dir, 'syllabus (1).pdf')).size).toBe(204800);
    expect(Math.round(fs.statSync(path.join(dir, 'syllabus (1).pdf')).mtimeMs / 1000)).toBe(1788220800);
    expect(fs.readdirSync(dir).filter((f) => f.endsWith('.part'))).toEqual([]);
  });

  it('never creates anything through a symlinked course folder that points outside', async () => {
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'mss-outside-'));
    fs.symlinkSync(outside, path.join(downloads, 'ALG-1'));
    await fails('download_file', { files: [{ cmid: 507, file: 'week1/lab.pdf' }] }, /outside the download folder/);
    expect(fs.readdirSync(outside)).toEqual([]);
    expect(fileCalls()).toHaveLength(0);
  });

  it('maps server answers: 404 → gone, redirect → refused, accessexception → not allowed, invalidtoken → log in again', async () => {
    await fails('download_file', { files: [{ cmid: 507, file: 'gone.pdf' }] }, /no longer available/);
    moodle.setFileMode('redirect');
    await fails('download_file', { files: [{ cmid: 507, file: 'week1/lab.pdf' }] }, /outside Moodle/);
    moodle.setFileMode('accessexception');
    await fails('download_file', { files: [{ cmid: 507, file: 'week1/lab.pdf' }] }, /does not allow this account/);
    moodle.setFileMode('ok');
    moodle.revokeToken();
    await fails('download_file', { files: [{ cmid: 507, file: 'week1/lab.pdf' }] }, /Log in again/);
    // Nothing half-written anywhere.
    // Nothing half-written, and no empty folders, anywhere.
    expect(fs.readdirSync(downloads)).toEqual([]);
  });
});

describe('download plumbing (unit)', () => {
  it('pluginfileUrl: same origin and web-service path only; &amp; decoded; any token parameter dropped', () => {
    const root = 'https://m.example.edu/2026-27';
    expect(pluginfileUrl(root, `${root}/webservice/pluginfile.php/1/a/b.pdf?forcedownload=1&amp;x=2`)).toBe(`${root}/webservice/pluginfile.php/1/a/b.pdf?forcedownload=1&x=2`);
    expect(pluginfileUrl(root, `${root}/webservice/pluginfile.php/1/b.pdf?token=abc`)).toBe(`${root}/webservice/pluginfile.php/1/b.pdf`);
    expect(pluginfileUrl(root, `${root}/webservice/pluginfile.php?file=%2F1%2Fb.pdf`)).toContain('?file=');
    for (const bad of [
      'https://evil.example/2026-27/webservice/pluginfile.php/1/b.pdf',
      'http://m.example.edu/2026-27/webservice/pluginfile.php/1/b.pdf',
      'https://m.example.edu/2025-26/webservice/pluginfile.php/1/b.pdf',
      `${root}/pluginfile.php/1/b.pdf`,
      `${root}/webservice/pluginfile.php`,
      'https://user:pw@m.example.edu/2026-27/webservice/pluginfile.php/1/b.pdf',
      'not a url',
    ]) {
      expect(() => pluginfileUrl(root, bad), bad).toThrow(HttpError);
    }
  });

  it('stops a body that grows past the cap, and a stalled body after the idle timeout', async () => {
    const big = new MoodleClient(moodle.wwwroot, FAKE_TOKEN, { limiter: new Limiter(2, 0), downloadTimeouts: { headersMs: 5000 } });
    const url = `${moodle.wwwroot}/webservice/pluginfile.php/7/mod_resource/content/0/syllabus.pdf`;
    await expect(big.download(url, { maxBytes: 1000, write: () => {} })).rejects.toBeInstanceOf(FileTooLargeError);
    moodle.setFileMode('slow');
    // headersMs under the test's own limit: a hang before the headers fails with its reason, not a test timeout.
    const slow = new MoodleClient(moodle.wwwroot, FAKE_TOKEN, {
      limiter: new Limiter(2, 0),
      downloadTimeouts: { idleMs: 200, headersMs: 5000 },
    });
    await expect(slow.download(url, { maxBytes: 1e9, write: () => {} })).rejects.toThrow(/stalled/);
  });

  it('holds the limiter slot until the REST body is read', async () => {
    const events: string[] = [];
    let n = 0;
    const fetch = async () => {
      const id = ++n;
      events.push(`start ${id}`);
      const body = new ReadableStream({
        async start(c) {
          await new Promise((r) => setTimeout(r, 30));
          c.enqueue(new TextEncoder().encode('{"ok":1}'));
          events.push(`body ${id}`);
          c.close();
        },
      });
      return new Response(body, { status: 200, headers: { 'content-type': 'application/json' } });
    };
    const c = new MoodleClient('https://m.example.edu', FAKE_TOKEN, { fetch, limiter: new Limiter(1, 0) });
    await Promise.all([c.call('core_webservice_get_site_info'), c.call('core_webservice_get_site_info')]);
    expect(events).toEqual(['start 1', 'body 1', 'start 2', 'body 2']);
  });

  it('a sink error (disk full) passes through unwrapped and cancels the body', async () => {
    let cancelled = false;
    const fetch = async () =>
      new Response(
        new ReadableStream({
          pull(c) {
            c.enqueue(new Uint8Array(10));
          },
          cancel() {
            cancelled = true;
          },
        }),
        { status: 200, headers: { 'content-type': 'application/pdf', 'content-disposition': 'attachment' } },
      );
    const c = new MoodleClient('https://m.example.edu', FAKE_TOKEN, { fetch, limiter: new Limiter(2, 0) });
    const full = Object.assign(new Error('ENOSPC: no space left on device'), { code: 'ENOSPC' });
    await expect(
      c.download('https://m.example.edu/webservice/pluginfile.php/1/a.pdf', {
        maxBytes: 1e9,
        write: () => {
          throw full;
        },
      }),
    ).rejects.toBe(full);
    expect(cancelled).toBe(true);
  });

  it('download timeouts start when the request starts, not while queued for a limiter slot', async () => {
    const limiter = new Limiter(1, 0);
    const c = new MoodleClient(moodle.wwwroot, FAKE_TOKEN, { limiter, downloadTimeouts: { headersMs: 100, idleMs: 100 } });
    const busy = limiter.run(() => new Promise((r) => setTimeout(r, 300)));
    const got = await c.download(`${moodle.wwwroot}/webservice/pluginfile.php/7/mod_resource/intro/notes.pdf`, { maxBytes: 1e9, write: () => {} });
    await busy;
    expect(got.bytes).toBe(1200);
  });

  it('REST: a 200 that is not JSON (maintenance page) is one request and a clear error, not three retries', async () => {
    let n = 0;
    const fetch = async () => (n++, new Response('<html>Maintenance</html>', { status: 200, headers: { 'content-type': 'text/html' } }));
    const c = new MoodleClient('https://m.example.edu', FAKE_TOKEN, { fetch, limiter: new Limiter(2, 0), sleep: async () => {} });
    await expect(c.call('core_webservice_get_site_info')).rejects.toThrow(/did not answer .* with data/);
    expect(n).toBe(1);
  });

  it('REST: a call that never completes times out (not retried)', async () => {
    let n = 0;
    const fetch = (_u: string, init: RequestInit) =>
      new Promise<Response>((_r, reject) => {
        n++;
        init.signal?.addEventListener('abort', () => reject(new Error('aborted')));
      });
    const c = new MoodleClient('https://m.example.edu', FAKE_TOKEN, { fetch, limiter: new Limiter(2, 0), restTimeoutMs: 50, sleep: async () => {} });
    await expect(c.call('core_webservice_get_site_info')).rejects.toThrow(/within 0 s|did not answer/);
    expect(n).toBe(1);
  });

  it('sanitises names the same way on every OS', () => {
    expect(sanitiseSegment('Tema 1: intro?.pdf')).toBe('Tema 1 intro.pdf');
    expect(sanitiseSegment('.hidden')).toBe('_hidden');
    expect(sanitiseSegment('name. . ')).toBe('name');
    expect(sanitiseSegment('nul.tar.gz')).toBe('_nul.tar.gz');
    // Windows ignores trailing dots and spaces, so these are device names too.
    expect(sanitiseSegment('CON .pdf')).toBe('_CON.pdf');
    expect(sanitiseSegment('COM1 .txt')).toBe('_COM1.txt');
    expect(sanitiseSegment('aux. .docx')).toBe('_aux.docx');
    expect(sanitiseSegment('CONIN$.txt')).toBe('_CONIN$.txt');
    expect(sanitiseSegment('conout$')).toBe('_conout$');
    expect(sanitiseSegment('console.pdf')).toBe('console.pdf');
    expect(sanitiseSegment('  ')).toBe('file');
    expect(sanitiseSegment('Cafe\u0301.pdf')).toBe('Café.pdf');
    const long = sanitiseSegment(`${'é'.repeat(200)}.pdf`);
    expect(Buffer.byteLength(long)).toBeLessThanOrEqual(180);
    expect(long.endsWith('.pdf')).toBe(true);
    expect(sanitiseSegment('report\u202efdp.exe')).toBe('reportfdp.exe');
    expect(sanitiseSegment('zero\u200bwidth.pdf')).toBe('zerowidth.pdf');
    expect(sanitiseRelative('../../etc/passwd', null)).toEqual(['etc', 'passwd']);
    expect(sanitiseRelative('a\\..\\b.pdf', null)).toEqual(['a..b.pdf']);
    expect(sanitiseRelative('', 'application/pdf')).toEqual(['file.pdf']);
  });

  it('settings: empty or "${…}" means unset; default folder; limit clamped to 1–500 MB; relative folder refused', () => {
    expect(envSetting('X', { X: '${user_config.download_dir}' })).toBeUndefined();
    expect(envSetting('X', { X: '  ' })).toBeUndefined();
    expect(envSetting('X', { X: '/a' })).toBe('/a');
    const d = downloadSettings({});
    expect(d).toMatchObject({ dir: path.join(os.homedir(), 'Downloads', 'Moodle Study'), isDefault: true, maxBytes: 100 * 1_048_576 });
    expect(downloadSettings({ MOODLE_MAX_DOWNLOAD_MB: '9000' }).maxBytes).toBe(500 * 1_048_576);
    expect(downloadSettings({ MOODLE_MAX_DOWNLOAD_MB: 'lots' }).maxBytes).toBe(100 * 1_048_576);
    expect(() => downloadSettings({ MOODLE_DOWNLOAD_DIR: 'relative/dir' })).toThrow(/absolute/);
  });
});
