import fs from 'node:fs/promises';
import path from 'node:path';
import { configDir } from './paths.js';
import type { LoginMethod } from '../presets.js';

export interface Site {
  alias: string;
  wwwroot: string;
  sitename: string;
  typeoflogin: number;
  preset?: string;
  loginMethods: LoginMethod[];
  addedAt: string;
}

export interface SitesConfig {
  version: 1;
  defaultSite?: string;
  sites: Site[];
}

const EMPTY: SitesConfig = { version: 1, sites: [] };

/** Exact wwwroot: https, no trailing slash (the launch signature depends on it). */
export function normalizeWwwroot(input: string): string {
  let url: URL;
  try {
    url = new URL(input.trim());
  } catch {
    throw new Error(`Not a valid URL: ${input}`);
  }
  const local = url.hostname === '127.0.0.1' || url.hostname === 'localhost';
  if (url.protocol !== 'https:' && !(local && url.protocol === 'http:')) {
    throw new Error('Moodle site URL must use https.');
  }
  if (url.search || url.hash) throw new Error('Give the site root URL, without ?query or #fragment.');
  return `${url.origin}${url.pathname}`.replace(/\/+$/, '');
}

export function aliasFor(wwwroot: string): string {
  const u = new URL(wwwroot);
  const last = u.pathname.split('/').filter(Boolean).pop();
  return (last ?? u.hostname).toLowerCase().replace(/[^a-z0-9._-]/g, '-');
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
    const tmp = `${this.file}.${process.pid}.tmp`;
    await fs.writeFile(tmp, JSON.stringify(config, null, 2) + '\n', { mode: 0o600 });
    await fs.rename(tmp, this.file);
  }

  /** Resolves an alias (or the default site) to a configured site. */
  async resolve(alias?: string): Promise<Site> {
    const config = await this.load();
    if (config.sites.length === 0) throw new Error('No Moodle site configured yet. Add one with add_site.');
    const wanted = alias ?? config.defaultSite ?? (config.sites.length === 1 ? config.sites[0]!.alias : undefined);
    if (!wanted) throw new Error(`Several sites configured; pass site (one of: ${config.sites.map((s) => s.alias).join(', ')}).`);
    const site = config.sites.find((s) => s.alias === wanted);
    if (!site) throw new Error(`Unknown site "${wanted}". Configured: ${config.sites.map((s) => s.alias).join(', ')}.`);
    return site;
  }

  /**
   * Adds a site, or replaces the entry with the same wwwroot (which may rename its alias; the
   * keychain item is keyed by wwwroot, so it stays valid). Refuses to point an existing alias at a
   * different wwwroot: that would drop the old site from the config and orphan its keychain item.
   */
  async upsert(site: Site, makeDefault: boolean): Promise<SitesConfig> {
    const config = await this.load();
    const clash = config.sites.find((s) => s.alias === site.alias && s.wwwroot !== site.wwwroot);
    if (clash) {
      throw new Error(
        `Alias "${site.alias}" is already used by ${clash.wwwroot}. Choose another alias, or remove that site first (remove_site ${site.alias}).`,
      );
    }
    const replaced = config.sites.find((s) => s.wwwroot === site.wwwroot);
    const others = config.sites.filter((s) => s.wwwroot !== site.wwwroot);
    const defaultWasReplaced = replaced !== undefined && config.defaultSite === replaced.alias;
    const next: SitesConfig = {
      ...config,
      sites: [...others, site],
      defaultSite: makeDefault || defaultWasReplaced || !config.defaultSite ? site.alias : config.defaultSite,
    };
    await this.save(next);
    return next;
  }

  async remove(alias: string): Promise<Site> {
    const config = await this.load();
    const site = config.sites.find((s) => s.alias === alias);
    if (!site) throw new Error(`Unknown site "${alias}".`);
    const sites = config.sites.filter((s) => s.alias !== alias);
    await this.save({ ...config, sites, defaultSite: config.defaultSite === alias ? sites[0]?.alias : config.defaultSite });
    return site;
  }
}
