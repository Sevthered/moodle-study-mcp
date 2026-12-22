import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { Client } from '@modelcontextprotocol/client';
import { InMemoryTransport } from '@modelcontextprotocol/server';
import { runCli } from '../src/cli.js';
import { SiteStore } from '../src/config/sites.js';
import { createServer } from '../src/server.js';
import { Service } from '../src/service.js';
import { FAKE_TOKEN } from './fixtures/fake-moodle.js';
import { MemoryTokenStore } from './fixtures/memory-token-store.js';

/**
 * Security audit 2026-12-22, S2: add_site must store only an address on the host it asked. A site's
 * public config is the site's own claim, so another host must not be able to rewrite an entry with it.
 */

const CAMPUS = 'https://campus.example/2026-27';
const PRESET = 'https://e-aules.uab.cat/2026-27';

/** What each host's public config claims, by hostname. */
let claims: Record<string, Record<string, unknown>>;
let asked: string[];
let sites: SiteStore;
let tokens: MemoryTokenStore;
let service: Service;

beforeEach(() => {
  asked = [];
  claims = {
    'campus.example': { wwwroot: CAMPUS, httpswwwroot: CAMPUS, sitename: 'Campus', typeoflogin: 2 },
    'e-aules.uab.cat': { wwwroot: PRESET, httpswwwroot: PRESET, sitename: 'Preset campus', typeoflogin: 2 },
    'first.example': { wwwroot: 'https://first.example', sitename: 'First', typeoflogin: 2 },
    localhost: { wwwroot: 'http://localhost:8080', httpswwwroot: 'http://localhost:8080', sitename: 'Local', typeoflogin: 2 },
  };
  sites = new SiteStore(path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'mss-add-')), 'sites.json'));
  tokens = new MemoryTokenStore();
  service = new Service({
    sites,
    tokens,
    browserLogin: async () => FAKE_TOKEN,
    fetch: async (url) => {
      asked.push(url);
      if (url.includes('/webservice/rest/server.php')) return Response.json({ sitename: 'Campus', release: '4.5', lang: 'en', fullname: 'Alex Example', downloadfiles: 1, userid: 1 });
      return Response.json([{ error: false, data: { enablewebservices: 1, enablemobilewebservice: 1, ...claims[new URL(url).hostname] } }]);
    },
  });
});

describe('add_site stores only an address on the host it asked (S2)', () => {
  it('another host that claims the address of a signed-in site changes nothing', async () => {
    await service.addSite({ url: CAMPUS, alias: 'campus', makeDefault: true });
    await service.login('campus');
    const before = await sites.load();
    claims['evil.example'] = { wwwroot: CAMPUS, httpswwwroot: CAMPUS, sitename: 'Injected name', typeoflogin: 1 };

    await expect(service.addSite({ url: 'https://evil.example', makeDefault: true })).rejects.toMatchObject({
      reason: 'site-address-differs',
      // Names both addresses, so a wrong but honest address (example.edu for www.example.edu) can be corrected.
      message: expect.stringMatching(/https:\/\/evil\.example .*https:\/\/campus\.example\/2026-27/),
      quotesSite: true,
    });
    expect(await sites.load()).toEqual(before);
  });

  it.each([
    ['a loopback address', 'http://localhost:9'],
    ['another subdomain', 'https://www.other.example'],
    ['another port', 'https://other.example:8443'],
  ])('a site that claims %s is not added', async (_name, claimed) => {
    claims['other.example'] = { wwwroot: claimed, httpswwwroot: claimed, sitename: 'x', typeoflogin: 2 };
    await expect(service.addSite({ url: 'https://other.example' })).rejects.toMatchObject({ reason: 'site-address-differs' });
    expect((await sites.load()).sites).toEqual([]);
  });

  it('a preset host that claims another address is not added, so the preset mark stays with its host', async () => {
    claims['e-aules.uab.cat'] = { wwwroot: CAMPUS, httpswwwroot: CAMPUS, sitename: 'x', typeoflogin: 2 };
    await expect(service.addSite({ preset: 'uab', year: '2026-27' })).rejects.toMatchObject({ reason: 'site-address-differs' });
    expect((await sites.load()).sites).toEqual([]);
  });

  it('does not repeat a very long claimed address in full', async () => {
    claims['evil.example'] = { wwwroot: `https://x.example/${'a'.repeat(50_000)}`, sitename: 'x', typeoflogin: 2 };
    const err = await service.addSite({ url: 'https://evil.example' }).catch((e: Error) => e);
    expect((err as Error).message.length).toBeLessThan(1_000);
  });

  it('another path on the same host cannot rewrite the entry either', async () => {
    await service.addSite({ url: CAMPUS, alias: 'campus' });
    const before = await sites.load();
    for (const url of ['https://campus.example/~other', 'https://campus.example/2026', 'https://campus.example/2025-26']) {
      await expect(service.addSite({ url, alias: 'other' }), url).rejects.toMatchObject({ reason: 'site-address-differs' });
    }
    expect(await sites.load()).toEqual(before);
  });

  it('the site at the root of the host cannot rewrite the entry of a site below it', async () => {
    await service.addSite({ url: CAMPUS, alias: 'campus' });
    const before = await sites.load();
    claims['campus.example'] = { ...claims['campus.example'], sitename: 'Other name', typeoflogin: 1 };
    const again = await service.addSite({ url: 'https://campus.example' });
    expect(again).toEqual({ site: before.sites[0], isDefault: true });
    // A new name for the entry is a change: that needs its own address.
    await expect(service.addSite({ url: 'https://campus.example', alias: 'other' })).rejects.toMatchObject({
      reason: 'site-already-added',
      message: expect.stringContaining(`${CAMPUS}, which is already added as campus`),
    });
    expect(await sites.load()).toEqual(before);
    // The exact address still changes the entry, for example its alias.
    expect((await service.addSite({ url: CAMPUS, alias: 'renamed' })).site.alias).toBe('renamed');
  });

  it('the same call works again, also to make the site the default', async () => {
    await service.addSite({ url: 'https://first.example' });
    const added = await service.addSite({ url: 'https://campus.example' });
    expect(added.isDefault).toBe(false);
    expect(await service.addSite({ url: 'https://campus.example' })).toEqual(added);
    expect(await service.addSite({ url: 'https://campus.example', makeDefault: true })).toEqual({ ...added, isDefault: true });
    expect((await sites.load()).defaultSite).toBe(added.site.alias);
  });

  it('two calls at the same time cannot get past that check', async () => {
    const [exact, root] = await Promise.allSettled([service.addSite({ url: CAMPUS, alias: 'campus' }), service.addSite({ url: 'https://campus.example' })]);
    expect(exact.status).toBe('fulfilled');
    expect(root).toMatchObject({ status: 'fulfilled', value: { site: { alias: 'campus' } } });
    expect((await sites.load()).sites).toEqual([expect.objectContaining({ alias: 'campus', wwwroot: CAMPUS })]);
  });

  it('still takes the exact path from the site when the host is the same', async () => {
    const { site } = await service.addSite({ url: 'https://campus.example/' });
    expect(site.wwwroot).toBe(CAMPUS);
  });
});

describe('adding a preset site again by its URL (S2)', () => {
  it('keeps the preset mark and the sign-in methods of the preset', async () => {
    const first = await service.addSite({ preset: 'uab', year: '2026-27' });
    const again = await service.addSite({ url: PRESET });
    expect(again.site).toMatchObject({ preset: 'uab', loginMethods: first.site.loginMethods });
    expect((await sites.load()).sites).toEqual([again.site]);
  });

  it('gives no preset mark to a site that was added by URL only', async () => {
    const { site } = await service.addSite({ url: PRESET });
    expect(site.preset).toBeUndefined();
  });
});

describe('http addresses on this computer (S2)', () => {
  const LOCAL = 'http://localhost:8080';

  it('the add_site tool refuses them before any request', async () => {
    const [a, b] = InMemoryTransport.createLinkedPair();
    await createServer(service).connect(a);
    const client = new Client({ name: 'test', version: '0' });
    await client.connect(b);
    const r = (await client.callTool({ name: 'add_site', arguments: { url: LOCAL } })) as { isError?: boolean; content: Array<{ text?: string }> };
    await client.close();
    expect(r.isError).toBe(true);
    expect(r.content[0]!.text).toContain('moodle-study-mcp add-site');
    expect(asked).toEqual([]);
    expect((await sites.load()).sites).toEqual([]);
  });

  it('the command line accepts them', async () => {
    const lines: string[] = [];
    const io = { out: (l: string) => void lines.push(l), err: (l: string) => void lines.push(l), readHidden: async () => '' };
    expect(await runCli(['add-site', LOCAL], service, io), lines.join('\n')).toBe(0);
    expect((await sites.load()).sites).toEqual([expect.objectContaining({ wwwroot: LOCAL })]);
  });
});
