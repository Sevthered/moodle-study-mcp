import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { captureTokenViaBrowser, type BrowserLoginOptions } from '../src/auth/browser-login.js';
import { signatureBases } from '../src/auth/apptoken.js';
import { runCli } from '../src/cli.js';
import { SiteStore } from '../src/config/sites.js';
import { Service } from '../src/service.js';
import { FAKE_TOKEN } from './fixtures/fake-moodle.js';
import { MemoryTokenStore } from './fixtures/memory-token-store.js';

/**
 * Security audit 2026-12-22, S13: a sign-in must accept only an app link that the added site issued.
 * Another site can send the student on to the real campus with this attempt's passport; the campus
 * then issues a real token, which must not be sent to the site that asked for the sign-in.
 */

const OTHER = 'https://other.example';
const CAMPUS = 'https://campus.example/2026-27';

/** The app link a Moodle at `wwwroot` issues for `passport`: its signature is md5(wwwroot + passport). */
const appLink = (wwwroot: string, passport: string) =>
  `moodlemobile://token=${Buffer.from(`${crypto.createHash('md5').update(wwwroot + passport).digest('hex')}:::${FAKE_TOKEN}`).toString('base64')}`;

describe('addresses that may sign an app link (S13)', () => {
  it("accepts the site's own spelling of the stored address", () => {
    const own = ['http://moodle.example/m', 'https://Moodle.Example/m', 'https://moodle.example/m/'];
    expect(signatureBases('https://moodle.example/m', own)).toEqual(['https://moodle.example/m', ...own]);
  });
  it('drops every other address', () => {
    const others = [CAMPUS, 'https://moodle.example', 'https://moodle.example/other', 'https://moodle.example:8443/m', 'not a url', '', undefined];
    expect(signatureBases('https://moodle.example/m', others)).toEqual(['https://moodle.example/m']);
  });
});

describe('a site that claims the address of another site at sign-in (S13)', () => {
  async function setup() {
    let claim = OTHER;
    const sent: string[] = [];
    const seen: BrowserLoginOptions[] = [];
    const tokens = new MemoryTokenStore();
    const service = new Service({
      sites: new SiteStore(path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'mss-link-')), 'sites.json')),
      tokens,
      browserLogin: async (o) => (seen.push(o), FAKE_TOKEN),
      fetch: async (url, init) => {
        if (String(init.body).includes(FAKE_TOKEN)) sent.push(url);
        if (url.includes('/webservice/rest/server.php')) return Response.json({ sitename: 'x', release: '4.5', fullname: 'Alex Example', userid: 1 });
        return Response.json([{ data: { wwwroot: claim, httpswwwroot: claim, sitename: 'x', typeoflogin: 2, enablewebservices: 1, enablemobilewebservice: 1 } }]);
      },
    });
    await service.addSite({ url: OTHER });
    claim = CAMPUS;
    return { service, tokens, sent, seen };
  }

  it('login --manual refuses the link of the other site and sends its token nowhere', async () => {
    const t = await setup();
    const lines: string[] = [];
    const say = (l: string) => void lines.push(l);
    const readHidden = async () => appLink(CAMPUS, /passport=([a-f0-9]+)/.exec(lines.join('\n'))![1]!);
    expect(await runCli(['login', '--manual'], t.service, { out: say, err: say, readHidden })).toBe(1);
    expect(lines.join('\n')).toMatch(/Signature check failed/);
    // The pasted link cannot show which page issued it, so the student is told how to see that.
    expect(lines.join('\n')).toContain(`must start with ${OTHER}/admin/tool/mobile/launch.php`);
    expect(t.sent).toEqual([]);
    expect(t.tokens.items.size).toBe(0);
  });

  it('the browser sign-in is not given the claimed address', async () => {
    const t = await setup();
    await t.service.login(undefined);
    expect(t.seen[0]!.altWwwroots).not.toContain(CAMPUS);
  });
});

const hasChrome = ['/Applications/Google Chrome.app', '/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe'].some((p) => fs.existsSync(p));

describe.skipIf(!hasChrome)('app link opened by a page, in headless Chrome (S13)', () => {
  const servers: http.Server[] = [];
  afterEach(() => servers.splice(0).forEach((s) => (s.closeAllConnections(), s.close())));

  const listen = (port: number, handler: http.RequestListener) =>
    new Promise<string>((resolve, reject) => {
      const s = http.createServer(handler).once('error', reject);
      s.listen(port, '127.0.0.1', () => (servers.push(s), resolve(`http://127.0.0.1:${(s.address() as AddressInfo).port}`)));
    });
  /** launch.php of a real Moodle when the address has confirmed=1: a page that opens the app link. */
  const launchPage = (wwwroot: () => string): http.RequestListener => (req, res) => {
    const passport = new URL(req.url!, 'http://x').searchParams.get('passport') ?? '';
    res.setHeader('content-type', 'text/html');
    res.end(`<a id="launchapp" href="${appLink(wwwroot(), passport)}">Click here to launch the app</a><script>setTimeout(() => document.getElementById('launchapp').click(), 200)</script>`);
  };
  const signIn = (wwwroot: string) => captureTokenViaBrowser({ wwwroot, headless: true, timeoutMs: 20_000 });

  it('takes the link from launch.php of the site itself', async () => {
    let site = '';
    site = await listen(0, launchPage(() => site));
    expect(await signIn(site)).toBe(FAKE_TOKEN);
  }, 60_000);

  it('takes the link when the site writes its own launch.php address with a double slash', async () => {
    let host = '';
    host = await listen(0, (req, res) => {
      const u = new URL(req.url!, 'http://x');
      const location = u.pathname.startsWith('/m//') ? appLink(`${host}/m`, u.searchParams.get('passport') ?? '') : `${host}/m//admin/tool/mobile/launch.php${u.search}`;
      res.writeHead(302, { location }).end();
    });
    expect(await signIn(`${host}/m`)).toBe(FAKE_TOKEN);
  }, 60_000);

  it('refuses a correctly signed redirect that another site on the same host issued', async () => {
    let campus = '';
    let answered = 0;
    campus = await listen(0, (req, res) => {
      const u = new URL(req.url!, 'http://x');
      const passport = u.searchParams.get('passport') ?? '';
      if (u.pathname.startsWith('/~other/')) return void res.writeHead(302, { location: `/admin/tool/mobile/launch.php?passport=/~other${passport}` }).end();
      answered++;
      res.writeHead(302, { location: appLink(campus, passport) }).end();
    });
    await expect(signIn(`${campus}/~other`)).rejects.toMatchObject({ reason: 'launch-link-other-site' });
    expect(answered).toBeGreaterThan(0);
  }, 60_000);

  /**
   * A campus and a second site whose address is the campus address plus "1". md5(wwwroot + passport)
   * has no separator, so the second site gets a valid signature from the campus by moving the "1" into
   * the passport (in real life: campus.example.evil.example).
   */
  async function lookAlike(campusPage: (campus: () => string) => http.RequestListener, evilPage: (target: string, res: http.ServerResponse) => void) {
    for (let i = 0; i < 20; i++) {
      const port = 2000 + crypto.randomInt(4000);
      let campus = '';
      campus = await listen(port, campusPage(() => campus)).catch(() => '');
      if (!campus) continue;
      const evil = await listen(port * 10 + 1, (req, res) => {
        const passport = new URL(req.url!, 'http://x').searchParams.get('passport') ?? '';
        evilPage(`${campus}/admin/tool/mobile/launch.php?passport=1${passport}`, res);
      }).catch(() => '');
      if (evil) return evil;
    }
    throw new Error('no free pair of ports');
  }

  it('refuses a correctly signed link that a page of another site opens', async () => {
    const evil = await lookAlike(launchPage, (target, res) => res.writeHead(302, { location: `${target}&confirmed=1` }).end());
    await expect(signIn(evil)).rejects.toMatchObject({ reason: 'launch-link-other-site' });
  }, 60_000);

  it('refuses a correctly signed redirect of another site while the page of the added site is still shown', async () => {
    let answered = 0;
    const evil = await lookAlike(
      (campus) => (req, res) => {
        const passport = new URL(req.url!, 'http://x').searchParams.get('passport');
        if (!passport) return void res.writeHead(404).end();
        answered++;
        res.writeHead(302, { location: appLink(campus(), passport) }).end();
      },
      // Its own launch.php is a page, so the browser still shows that address when the campus answers.
      (target, res) => res.writeHead(200, { 'content-type': 'text/html' }).end(`<script>setTimeout(() => (location.href = ${JSON.stringify(target)}), 200)</script>`),
    );
    await expect(signIn(evil)).rejects.toMatchObject({ reason: 'launch-link-other-site' });
    expect(answered).toBeGreaterThan(0);
  }, 60_000);
});
