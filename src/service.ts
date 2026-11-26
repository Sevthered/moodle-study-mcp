import { TtlCache, TTL } from './cache.js';
import { SiteStore, aliasFor, normalizeWwwroot, type Site } from './config/sites.js';
import { KeychainUnavailableError, OsTokenStore, type TokenStore, type TokenSource } from './auth/token-store.js';
import { captureTokenViaBrowser, type BrowserLoginOptions } from './auth/browser-login.js';
import { MoodleClient, type FetchLike } from './moodle/client.js';
import { getPublicConfig, LOGIN_VIA_APP } from './moodle/public-config.js';
import { NotSignedInError } from './moodle/errors.js';
import { PRESETS, currentAcademicYear, isAcademicYear, type LoginMethod } from './presets.js';
import { Limiter } from './moodle/limiter.js';

export interface ServiceDeps {
  sites?: SiteStore;
  tokens?: TokenStore;
  fetch?: FetchLike;
  browserLogin?: (opts: BrowserLoginOptions) => Promise<string>;
  limiterFactory?: () => Limiter;
}

/** Fields we keep from core_webservice_get_site_info: the student's own, nothing secret. */
export interface SiteInfo {
  sitename: string;
  release: string;
  lang: string;
  fullname: string;
  downloadfiles: boolean;
}

export interface Course {
  id: number;
  shortname: string;
  fullname: string;
  category: string | null;
  startdate: string | null;
  enddate: string | null;
  progress: number | null;
  url: string;
}

export type CourseStatus = 'current' | 'past' | 'future' | 'all';
const CLASSIFICATION: Record<CourseStatus, string> = { current: 'inprogress', past: 'past', future: 'future', all: 'all' };

const iso = (seconds: unknown) => (typeof seconds === 'number' && seconds > 0 ? new Date(seconds * 1000).toISOString().slice(0, 10) : null);

/**
 * typeoflogin 1: launch.php works only right after a login, which the automated browser can
 * arrange but a user's own browser cannot — so no manual method. Presets override.
 */
export function loginMethodsFor(typeoflogin: number, presetId?: string): LoginMethod[] {
  const preset = presetId ? PRESETS[presetId] : undefined;
  if (preset) return preset.loginMethods;
  return typeoflogin === LOGIN_VIA_APP ? ['browser', 'paste'] : ['browser', 'manual', 'paste'];
}

/** Terminal-only ways to sign in to a site, for error messages. */
export function otherLogins(site: Site): string {
  const ways = [];
  if (site.loginMethods.includes('manual')) ways.push(`"moodle-study-mcp login --manual --site ${site.alias}" (sign in with any browser)`);
  if (site.loginMethods.includes('paste')) ways.push(`"moodle-study-mcp login --paste --site ${site.alias}" (paste a token from Moodle's Security keys page)`);
  return ways.length ? `In a terminal, run ${ways.join(' or ')}.` : 'No other sign-in method is available for this site.';
}

export class Service {
  readonly sites: SiteStore;
  readonly tokens: TokenStore;
  private readonly fetch: FetchLike;
  private readonly browserLogin: (opts: BrowserLoginOptions) => Promise<string>;
  private readonly limiterFactory: () => Limiter;
  private readonly cache = new TtlCache();
  private readonly clients = new Map<string, { token: string; client: MoodleClient }>();
  private readonly limiters = new Map<string, Limiter>();

  constructor(deps: ServiceDeps = {}) {
    this.sites = deps.sites ?? new SiteStore();
    this.tokens = deps.tokens ?? new OsTokenStore();
    this.fetch = deps.fetch ?? ((u, i) => fetch(u, i));
    this.browserLogin = deps.browserLogin ?? captureTokenViaBrowser;
    this.limiterFactory = deps.limiterFactory ?? (() => new Limiter());
  }

  // ---- sites ---------------------------------------------------------------------------------

  async addSite(input: { url?: string; preset?: string; year?: string; alias?: string; makeDefault?: boolean }) {
    let wwwroot: string;
    let preset: (typeof PRESETS)[string] | undefined;
    let alias = input.alias;
    if (input.preset) {
      preset = PRESETS[input.preset];
      if (!preset) throw new Error(`Unknown preset "${input.preset}". Known: ${Object.keys(PRESETS).join(', ')}.`);
      const year = input.year ?? currentAcademicYear();
      if (!isAcademicYear(year)) throw new Error(`year must look like 2026-27, got "${year}".`);
      wwwroot = preset.urlFor(year);
      alias ??= year;
    } else if (input.url) {
      wwwroot = normalizeWwwroot(input.url);
    } else {
      throw new Error('Give either url or preset.');
    }
    alias ??= aliasFor(wwwroot);
    if (!/^[a-z0-9][a-z0-9._-]{0,40}$/i.test(alias)) throw new Error('alias may use letters, digits, ".", "_" and "-" only.');

    const pc = await getPublicConfig(wwwroot, this.fetch);
    if (!pc.enablewebservices || !pc.enablemobilewebservice) {
      throw new Error(`${wwwroot} has the Moodle mobile web service disabled; this tool cannot work there.`);
    }
    const canonical = normalizeWwwroot(pc.httpswwwroot || pc.wwwroot || wwwroot);
    const methods = loginMethodsFor(pc.typeoflogin, preset?.id);
    const site: Site = {
      alias,
      wwwroot: canonical,
      sitename: pc.sitename,
      typeoflogin: pc.typeoflogin,
      preset: preset?.id,
      loginMethods: methods,
      addedAt: new Date().toISOString(),
    };
    const config = await this.sites.upsert(site, input.makeDefault ?? false);
    return { site, isDefault: config.defaultSite === site.alias };
  }

  /**
   * Deletes the site's keychain item first, then removes the site. If the delete fails the site
   * stays configured, so the token is never orphaned out of reach of logout/remove_site.
   */
  async removeSite(alias: string) {
    const site = await this.sites.resolve(alias);
    let tokenDeleted: boolean;
    try {
      tokenDeleted = await this.deleteToken(site);
    } catch (err) {
      throw new Error(`${(err as Error).message} ${site.alias} was kept, so you can try remove_site again.`);
    }
    await this.sites.remove(site.alias);
    this.forget(site);
    return { site, tokenDeleted };
  }

  /** False when nothing was stored, including when there is no usable keychain at all. */
  private async deleteToken(site: Site): Promise<boolean> {
    try {
      return await this.tokens.delete(site);
    } catch (err) {
      if (err instanceof KeychainUnavailableError) return false;
      throw err;
    }
  }

  /**
   * Login methods from the live public config (presets override), refreshing the stored site if
   * the admin changed typeoflogin since add_site.
   */
  async loginOptions(site: Site) {
    const pc = await getPublicConfig(site.wwwroot, this.fetch);
    const methods = loginMethodsFor(pc.typeoflogin, site.preset);
    let current = site;
    if (pc.typeoflogin !== site.typeoflogin || methods.join() !== site.loginMethods.join()) {
      current = { ...site, typeoflogin: pc.typeoflogin, loginMethods: methods };
      await this.sites.update(current);
    }
    return { site: current, pc };
  }

  // ---- auth ----------------------------------------------------------------------------------

  async login(alias: string | undefined, signal?: AbortSignal) {
    const { site, pc } = await this.loginOptions(await this.sites.resolve(alias));
    if (!site.loginMethods.includes('browser')) {
      throw new Error(`${site.alias} does not support browser login. ${otherLogins(site)}`);
    }
    const token = await this.browserLogin({
      wwwroot: site.wwwroot,
      altWwwroots: [pc.wwwroot, pc.httpswwwroot ?? ''],
      viaLoginPage: pc.typeoflogin === LOGIN_VIA_APP,
      signal,
    });
    return this.storeVerified(site, token);
  }

  /** Verifies a freshly captured token against the site, then stores it. Returns status only. */
  async storeVerified(site: Site, token: string) {
    const info = await this.siteInfoWith(site, token);
    await this.tokens.set(site, token);
    this.forget(site);
    return { site, info };
  }

  async authStatus(alias?: string) {
    const site = await this.sites.resolve(alias);
    const found = await this.tokens.get(site);
    if (!found) return { site, signedIn: false as const, source: null, info: null, error: null };
    try {
      const info = await this.siteInfo(site, true);
      return { site, signedIn: true as const, source: found.source, info, error: null };
    } catch (err) {
      return { site, signedIn: false as const, source: found.source, info: null, error: (err as Error).message };
    }
  }

  async logout(alias?: string) {
    const site = await this.sites.resolve(alias);
    const found = await this.tokens.get(site).catch(() => null);
    const deleted = await this.deleteToken(site);
    this.forget(site);
    return { site, deleted, envStillSet: found?.source === 'env' };
  }

  // ---- reads ---------------------------------------------------------------------------------

  async listSites() {
    const config = await this.sites.load();
    const rows = [];
    for (const site of config.sites) {
      let source: TokenSource | null = null;
      let info: SiteInfo | null = null;
      let error: string | null = null;
      try {
        source = (await this.tokens.get(site))?.source ?? null;
        if (source) info = await this.siteInfo(site);
      } catch (err) {
        error = (err as Error).message;
      }
      rows.push({ site, isDefault: config.defaultSite === site.alias, source, info, error });
    }
    return rows;
  }

  async siteInfo(site: Site, refresh = false): Promise<SiteInfo> {
    const client = await this.client(site);
    return this.cache.get(`${site.wwwroot}|site_info`, TTL.siteInfo, () => this.fetchSiteInfo(client), refresh);
  }

  async listCourses(alias: string | undefined, status: CourseStatus, query?: string, refresh = false) {
    const site = await this.sites.resolve(alias);
    const client = await this.client(site);
    const raw = await this.cache.get(
      `${site.wwwroot}|courses|${status}`,
      TTL.courses,
      () =>
        client.call<{ courses?: Array<Record<string, unknown>> }>('core_course_get_enrolled_courses_by_timeline_classification', {
          classification: CLASSIFICATION[status],
          limit: 0,
          offset: 0,
          sort: 'fullname',
        }),
      refresh,
    );
    let courses: Course[] = (raw.courses ?? []).map((c) => ({
      id: Number(c.id),
      shortname: String(c.shortname ?? ''),
      fullname: String(c.fullname ?? ''),
      category: typeof c.coursecategory === 'string' ? c.coursecategory : null,
      startdate: iso(c.startdate),
      enddate: iso(c.enddate),
      progress: typeof c.progress === 'number' && c.hasprogress !== false ? Math.round(c.progress) : null,
      url: `${site.wwwroot}/course/view.php?id=${Number(c.id)}`,
    }));
    if (query) {
      const q = query.toLowerCase();
      courses = courses.filter((c) => c.fullname.toLowerCase().includes(q) || c.shortname.toLowerCase().includes(q));
    }
    return { site, status, courses };
  }

  // ---- internals -----------------------------------------------------------------------------

  private async fetchSiteInfo(client: MoodleClient): Promise<SiteInfo> {
    const r = await client.call<Record<string, unknown>>('core_webservice_get_site_info');
    return {
      sitename: String(r.sitename ?? ''),
      release: String(r.release ?? ''),
      lang: String(r.lang ?? ''),
      fullname: String(r.fullname ?? ''),
      downloadfiles: Boolean(r.downloadfiles),
    };
  }

  private async siteInfoWith(site: Site, token: string): Promise<SiteInfo> {
    const client = new MoodleClient(site.wwwroot, token, { fetch: this.fetch, limiter: this.limiter(site) });
    return this.fetchSiteInfo(client);
  }

  private async client(site: Site): Promise<MoodleClient> {
    const found = await this.tokens.get(site);
    if (!found) throw new NotSignedInError(site.alias);
    const cached = this.clients.get(site.wwwroot);
    if (cached && cached.token === found.token) return cached.client;
    const client = new MoodleClient(site.wwwroot, found.token, { fetch: this.fetch, limiter: this.limiter(site) });
    this.clients.set(site.wwwroot, { token: found.token, client });
    return client;
  }

  private limiter(site: Site): Limiter {
    let l = this.limiters.get(site.wwwroot);
    if (!l) this.limiters.set(site.wwwroot, (l = this.limiterFactory()));
    return l;
  }

  private forget(site: Site) {
    this.clients.delete(site.wwwroot);
    this.cache.clearPrefix(`${site.wwwroot}|`);
  }
}
