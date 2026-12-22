import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { configDir } from './paths.js';
import type { LoginMethod } from '../presets.js';
import { ReasonError } from '../errors.js';
import { clip } from '../text.js';

export interface Site {
  alias: string;
  wwwroot: string;
  sitename: string;
  typeoflogin: number;
  preset?: string;
  loginMethods: LoginMethod[];
  addedAt: string;
  /** Set when a token was first stored: the student has signed in to this host on purpose. */
  confirmedAt?: string;
}

export interface SitesConfig {
  version: 1;
  defaultSite?: string;
  sites: Site[];
}

const EMPTY: SitesConfig = { version: 1, sites: [] };

/** One write chain per sites file, so concurrent add/remove calls in a process never lose an update. */
const writeQueues = new Map<string, Promise<unknown>>();

/** Exact wwwroot: https, no trailing slash (the launch signature depends on it). */
export function normalizeWwwroot(input: string): string {
  let url: URL;
  try {
    url = new URL(input.trim());
  } catch {
    // The input is not echoed: a mistaken paste could be a secret.
    throw new ReasonError('bad-url', 'Not a valid URL. Give the site root, e.g. https://moodle.example.edu');
  }
  const local = url.hostname === '127.0.0.1' || url.hostname === 'localhost';
  if (url.protocol !== 'https:' && !(local && url.protocol === 'http:')) {
    throw new ReasonError('not-https', 'Moodle site URL must use https.');
  }
  if (url.search || url.hash) throw new ReasonError('url-has-query', 'Give the site root URL, without ?query or #fragment.');
  return `${url.origin}${url.pathname}`.replace(/\/+$/, '');
}

/** Suffix of a site's env vars: "2026_27" for alias "2026-27". Lossy, so upsert refuses collisions. */
export function envSuffix(alias: string): string {
  return alias.toUpperCase().replace(/[^A-Z0-9]/g, '_');
}

export function aliasFor(wwwroot: string): string {
  const u = new URL(wwwroot);
  const last = u.pathname.split('/').filter(Boolean).pop();
  return (last ?? u.hostname).toLowerCase().replace(/[^a-z0-9._-]/g, '-');
}

/**
 * What adding the same address again must not lose: the record that the student signed in to it, and
 * the preset it came from (with the preset's sign-in methods) when it is added again by its URL.
 */
function keepRecords(site: Site, replaced: Site | undefined): Site {
  if (!replaced) return site;
  const kept = { ...site };
  if (replaced.confirmedAt && !site.confirmedAt) kept.confirmedAt = replaced.confirmedAt;
  if (replaced.preset && !site.preset) {
    kept.preset = replaced.preset;
    kept.loginMethods = replaced.loginMethods;
  }
  return kept;
}

export class SiteStore {
  constructor(private readonly file = path.join(configDir(), 'sites.json')) {}

  async load(): Promise<SitesConfig> {
    try {
      const parsed = JSON.parse(await fs.readFile(this.file, 'utf8')) as SitesConfig;
      return { ...EMPTY, ...parsed, sites: parsed.sites ?? [] };
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return { ...EMPTY, sites: [] };
      throw err;
    }
  }

  async save(config: SitesConfig): Promise<void> {
    await fs.mkdir(path.dirname(this.file), { recursive: true });
    const tmp = `${this.file}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`;
    try {
      await fs.writeFile(tmp, JSON.stringify(config, null, 2) + '\n', { mode: 0o600 });
      await fs.rename(tmp, this.file);
    } catch (err) {
      await fs.rm(tmp, { force: true }).catch(() => {});
      throw err;
    }
  }

  /** Runs a read-modify-write of this file after any earlier one in this process has finished. */
  private exclusive<T>(fn: () => Promise<T>): Promise<T> {
    const prev = writeQueues.get(this.file) ?? Promise.resolve();
    const run = prev.then(fn, fn);
    writeQueues.set(this.file, run.catch(() => {}));
    return run;
  }

  /** Resolves an alias (or the default site) to a configured site. */
  async resolve(alias?: string): Promise<Site> {
    const config = await this.load();
    if (config.sites.length === 0) throw new ReasonError('no-sites', 'No Moodle site configured yet. Add one with add_site.');
    const wanted = alias ?? config.defaultSite ?? (config.sites.length === 1 ? config.sites[0]!.alias : undefined);
    if (!wanted) throw new ReasonError('site-required', `Several sites configured; pass site (one of: ${config.sites.map((s) => s.alias).join(', ')}).`);
    const site = config.sites.find((s) => s.alias === wanted);
    if (!site) throw new ReasonError('unknown-site', `Unknown site "${wanted}". Configured: ${config.sites.map((s) => s.alias).join(', ')}.`);
    return site;
  }

  /**
   * Adds a site, or replaces the entry with the same wwwroot (which may rename its alias; the
   * keychain item is keyed by wwwroot, so it stays valid). Refuses to point an existing alias at a
   * different wwwroot: that would drop the old site from the config and orphan its keychain item.
   * `given.asked` is the address that was given for the site. Only its own address may change an entry,
   * because the site at the root of a host can claim the address of one below it: with another address
   * a stored entry stays as it is (it can become the default), and a new alias is refused.
   */
  upsert(site: Site, makeDefault: boolean, given: { asked: string; rename: boolean } = { asked: site.wwwroot, rename: true }): Promise<SitesConfig> {
    return this.exclusive(() => this.upsertNow(site, makeDefault, given));
  }

  private async upsertNow(site: Site, makeDefault: boolean, given: { asked: string; rename: boolean }): Promise<SitesConfig> {
    const config = await this.load();
    const replaced = config.sites.find((s) => s.wwwroot === site.wwwroot);
    if (replaced && given.asked !== site.wwwroot) {
      if (!given.rename || site.alias === replaced.alias) {
        const next = makeDefault ? { ...config, defaultSite: replaced.alias } : config;
        if (makeDefault) await this.save(next);
        return next;
      }
      throw new ReasonError(
        'site-already-added',
        `${given.asked} says that its address is ${clip(site.wwwroot, 300)}, which is already added as ${replaced.alias}. Nothing was changed. To change that site, add it with that address.`,
        true,
      );
    }
    const clash = config.sites.find((s) => s.alias === site.alias && s.wwwroot !== site.wwwroot);
    if (clash) {
      throw new ReasonError('alias-taken', 
        `Alias "${site.alias}" is already used by ${clash.wwwroot}. Choose another alias, or remove that site first (remove_site ${site.alias}).`,
      );
    }
    const envClash = config.sites.find((s) => s.wwwroot !== site.wwwroot && envSuffix(s.alias) === envSuffix(site.alias));
    if (envClash) {
      throw new ReasonError('alias-env-clash', 
        `Alias "${site.alias}" is too close to "${envClash.alias}": both map to the environment variable MOODLE_TOKEN_${envSuffix(site.alias)}. Choose another alias.`,
      );
    }
    const others = config.sites.filter((s) => s.wwwroot !== site.wwwroot);
    const defaultWasReplaced = replaced !== undefined && config.defaultSite === replaced.alias;
    const next: SitesConfig = {
      ...config,
      sites: [...others, keepRecords(site, replaced)],
      defaultSite: makeDefault || defaultWasReplaced || !config.defaultSite ? site.alias : config.defaultSite,
    };
    await this.save(next);
    return next;
  }

  /** Replaces the stored fields of an existing site (same alias and wwwroot); no-op if it is gone. */
  update(site: Site): Promise<void> {
    return this.exclusive(async () => {
      const config = await this.load();
      const i = config.sites.findIndex((s) => s.alias === site.alias && s.wwwroot === site.wwwroot);
      if (i < 0) return;
      config.sites[i] = site;
      await this.save(config);
    });
  }

  remove(alias: string): Promise<Site> {
    return this.exclusive(() => this.removeNow(alias));
  }

  private async removeNow(alias: string): Promise<Site> {
    const config = await this.load();
    const site = config.sites.find((s) => s.alias === alias);
    if (!site) throw new ReasonError('unknown-site', `Unknown site "${alias}".`);
    const sites = config.sites.filter((s) => s.alias !== alias);
    await this.save({ ...config, sites, defaultSite: config.defaultSite === alias ? sites[0]?.alias : config.defaultSite });
    return site;
  }
}
