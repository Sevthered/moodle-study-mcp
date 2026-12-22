import { TtlCache, TTL } from './cache.js';
import { SiteStore, aliasFor, normalizeWwwroot, type Site } from './config/sites.js';
import { KeychainUnavailableError, OsTokenStore, type TokenStore, type TokenSource } from './auth/token-store.js';
import { captureTokenViaBrowser, type BrowserLoginOptions } from './auth/browser-login.js';
import { MoodleClient, type FetchLike } from './moodle/client.js';
import { getPublicConfig, LOGIN_VIA_APP, type PublicConfig } from './moodle/public-config.js';
import { AuthExpiredError, FileGoneError, FileTooLargeError, MoodleError, NotSignedInError } from './moodle/errors.js';
import { downloadSettings } from './files/settings.js';
import { envSetting } from './config/env.js';
import { saveDownload } from './files/save.js';
import { extract, extractPageImages, IMAGE_KINDS, type ImageKind, type PageImage } from './files/extract.js';
import { docKind } from './files/kinds.js';
import { cleanPage, isGarbled, recombineAccents } from './files/pdf-text.js';
import type { ReadPage } from './files/paging.js';
import { log } from './log.js';
import { PRESETS, currentAcademicYear, isAcademicYear, type LoginMethod } from './presets.js';
import { Limiter } from './moodle/limiter.js';
import {
  CAP,
  MODULE_DETAIL,
  feedbackFileEntries,
  fileName,
  findAssignmentRecord,
  findModuleRecord,
  introFileEntries,
  isListedFile,
  projectFiles,
  submissionFileEntries,
  type FileArea,
  projectAssignments,
  projectEvent,
  projectGradeItems,
  projectItem,
  projectOverviewGrades,
  projectQuiz,
  projectSections,
  projectSubmissionStatus,
  type Deadline,
} from './study/project.js';
import { clip, htmlToText } from './text.js';
import { ReasonError } from './errors.js';
import { measureShape, type SiteShape } from './shape.js';

export interface ServiceDeps {
  sites?: SiteStore;
  tokens?: TokenStore;
  fetch?: FetchLike;
  browserLogin?: (opts: BrowserLoginOptions) => Promise<string>;
  limiterFactory?: () => Limiter;
  /** Tests and the benchmark only: lets the add_site tool take their http://127.0.0.1 site. No tool can set it. */
  allowHttp?: boolean;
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
// "all" includes courses the student hid on the Dashboard; the others leave them out (Moodle's rule).
const CLASSIFICATION: Record<CourseStatus, string> = { current: 'inprogress', past: 'past', future: 'future', all: 'allincludinghidden' };

const DAY = 86_400;
/** Trailing spaces per line, in linear time (a regex with /m is quadratic on long space runs). */
function trimLineEnds(text: string): string {
  return text
    .split('\n')
    .map((l) => l.trimEnd())
    .join('\n');
}

/** read_file input cap (D16 V4: fixed; the largest campus file is 44 MB). */
export const READ_MAX_BYTES = 64 * 1_048_576;
/** How far back get_upcoming_deadlines looks for overdue work. */
export const OVERDUE_DAYS = 30;
/** Moodle's limitnum for action events (its own maximum is 50). */
export const DEADLINE_LIMIT = 50;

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

/**
 * The site's own address, as its public config gives it (the launch signature needs the exact one).
 * It is only the site's claim, so it counts only when it is the address that was asked, or one below
 * it (asked for the host, got its /moodle). Otherwise another host, or another path on a shared host,
 * could rewrite the entry of another site, or make the tool store an address on this computer.
 */
function reportedWwwroot(asked: string, pc: PublicConfig): string {
  const reported = normalizeWwwroot(pc.httpswwwroot || pc.wwwroot || asked);
  if (reported === asked || reported.startsWith(`${asked}/`)) return reported;
  throw new ReasonError(
    'site-address-differs',
    `${asked} says that its address is ${clip(reported, 300)}, which is a different site. Nothing was added. If that is the correct address of the Moodle site, add that address instead.`,
    true,
  );
}

export class Service {
  readonly sites: SiteStore;
  readonly tokens: TokenStore;
  private readonly fetch: FetchLike;
  private readonly browserLogin: (opts: BrowserLoginOptions) => Promise<string>;
  private readonly limiterFactory: () => Limiter;
  private readonly allowHttp: boolean;
  private readonly cache = new TtlCache();
  /** read_file page texts: at most 8 files (up to ~4 MB each at the 2M-char cap). */
  private readonly readCache = new TtlCache(Date.now, 8);
  /** PDF bytes kept for page images: at most 2 files (up to 64 MB each). */
  private readonly bytesCache = new TtlCache(Date.now, 2);
  /** Page images by file and page (≤ 180 KB each), failures included: a page that timed out is not retried for 10 minutes. */
  private readonly imageCache = new TtlCache(Date.now, 24);
  /**
   * cmid → course, module type and instance, learned from every course-contents and assignment
   * listing (`${wwwroot}|${cmid}`). Lets a file lookup skip core_course_get_course_module: one Moodle
   * request per downloaded file instead of three (D23).
   */
  private readonly cmIndex = new Map<string, { course: number; modname: string; instance: number }>();
  private readonly clients = new Map<string, { token: string; client: MoodleClient }>();
  private readonly limiters = new Map<string, Limiter>();

  constructor(deps: ServiceDeps = {}) {
    this.sites = deps.sites ?? new SiteStore();
    this.tokens = deps.tokens ?? new OsTokenStore();
    this.fetch = deps.fetch ?? ((u, i) => fetch(u, i));
    this.browserLogin = deps.browserLogin ?? captureTokenViaBrowser;
    this.limiterFactory = deps.limiterFactory ?? (() => new Limiter());
    this.allowHttp = deps.allowHttp ?? false;
  }

  // ---- sites ---------------------------------------------------------------------------------

  /** `allowHttp`: the command line only. An http address is always on this computer (normalizeWwwroot). */
  async addSite(input: { url?: string; preset?: string; year?: string; alias?: string; makeDefault?: boolean; allowHttp?: boolean }) {
    let wwwroot: string;
    let preset: (typeof PRESETS)[string] | undefined;
    let alias = input.alias;
    if (input.preset) {
      preset = PRESETS[input.preset];
      if (!preset) throw new ReasonError('unknown-preset', `Unknown preset "${input.preset}". Known: ${Object.keys(PRESETS).join(', ')}.`);
      const year = input.year ?? currentAcademicYear();
      if (!isAcademicYear(year)) throw new ReasonError('bad-year', `year must look like 2026-27, got "${year}".`);
      wwwroot = preset.urlFor(year);
      alias ??= year;
    } else if (input.url) {
      wwwroot = normalizeWwwroot(input.url);
      if (wwwroot.startsWith('http:') && !(input.allowHttp ?? this.allowHttp)) {
        throw new ReasonError('http-needs-cli', 'A site with an http:// address (on this computer, for tests) can be added only in a terminal: moodle-study-mcp add-site <url>.');
      }
    } else {
      throw new ReasonError('bad-add-site-args', 'Give either url or preset.');
    }
    alias ??= aliasFor(wwwroot);
    if (!/^[a-z0-9][a-z0-9._-]{0,40}$/i.test(alias)) throw new ReasonError('bad-alias', 'alias may use letters, digits, ".", "_" and "-" only.');

    const pc = await getPublicConfig(wwwroot, this.fetch);
    if (!pc.enablewebservices || !pc.enablemobilewebservice) {
      throw new ReasonError('mobile-service-off', `${wwwroot} has the Moodle mobile web service disabled; this tool cannot work there.`);
    }
    const canonical = reportedWwwroot(wwwroot, pc);
    // Only its own address may change an entry: the site at the root of a host can claim one below it.
    const existing = canonical === wwwroot ? undefined : (await this.sites.load()).sites.find((s) => s.wwwroot === canonical);
    if (existing) {
      throw new ReasonError(
        'site-already-added',
        `${wwwroot} says that its address is ${clip(canonical, 300)}, which is already added as ${existing.alias}. Nothing was changed. To change that site, add it with that address.`,
        true,
      );
    }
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
    // The stored entry, which keeps some fields of the one it replaced.
    const stored = config.sites.find((s) => s.wwwroot === canonical) ?? site;
    return { site: stored, isDefault: config.defaultSite === stored.alias };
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
      throw new ReasonError('remove-site-failed', `${(err as Error).message} ${site.alias} was kept, so you can try remove_site again.`);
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
      throw new ReasonError('login-method-unsupported', `${site.alias} does not support browser login. ${otherLogins(site)}`);
    }
    // A site added by URL is confirmed in the browser before its first sign-in (prompt injection could
    // have added it). Presets are built in; a site with a stored token was signed in to before.
    const confirm = !site.preset && !site.confirmedAt && !(await this.tokens.get(site).catch(() => null));
    const token = await this.browserLogin({
      wwwroot: site.wwwroot,
      altWwwroots: [pc.wwwroot, pc.httpswwwroot ?? ''],
      viaLoginPage: pc.typeoflogin === LOGIN_VIA_APP,
      confirmHost: confirm ? new URL(site.wwwroot).host : undefined,
      signal,
    });
    return this.storeVerified(site, token);
  }

  /** Verifies a freshly captured token against the site, then stores it. Returns status only. */
  async storeVerified(site: Site, token: string) {
    const info = await this.siteInfoWith(site, token);
    await this.tokens.set(site, token);
    this.forget(site);
    if (!site.confirmedAt) {
      site = { ...site, confirmedAt: new Date().toISOString() };
      await this.sites.update(site);
    }
    return { site, info };
  }

  async authStatus(alias?: string) {
    const site = await this.sites.resolve(alias);
    const found = await this.tokens.get(site);
    if (!found) return { site, signedIn: false as const, source: null, info: null, error: null, rejected: false };
    try {
      const info = await this.siteInfo(site, true);
      return { site, signedIn: true as const, source: found.source, info, error: null, rejected: false };
    } catch (err) {
      // Only an auth error means the token is bad; a network or server error says nothing about it.
      return { site, signedIn: false as const, source: found.source, info: null, error: (err as Error).message, rejected: err instanceof AuthExpiredError };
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

  /**
   * A token set in the client config (MOODLE_TOKEN + MOODLE_URL) for a site that is not added yet:
   * the URL, so list_sites can say "add_site with this URL". Never the token.
   */
  async envSiteToAdd(env: NodeJS.ProcessEnv = process.env): Promise<string | null> {
    const url = envSetting('MOODLE_URL', env);
    if (!url || !envSetting('MOODLE_TOKEN', env)) return null;
    let wwwroot: string;
    try {
      wwwroot = normalizeWwwroot(url);
    } catch {
      return null;
    }
    const config = await this.sites.load();
    return config.sites.some((s) => s.wwwroot === wwwroot) ? null : wwwroot;
  }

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
    return (await this.siteInfoFull(site, refresh)).info;
  }

  /** The student's own Moodle user id, used only as a call parameter — never returned (D9). */
  private async ownUserId(site: Site): Promise<number> {
    return (await this.siteInfoFull(site)).userid;
  }

  private async siteInfoFull(site: Site, refresh = false) {
    const client = await this.client(site);
    return this.cache.get(`${site.wwwroot}|site_info`, TTL.siteInfo, () => this.fetchSiteInfo(client), refresh);
  }

  async listCourses(alias: string | undefined, status: CourseStatus, query?: string, refresh = false) {
    const site = await this.sites.resolve(alias);
    const client = await this.client(site);
    const raw = await this.cache.get(
      `${site.wwwroot}|courses|${status}`,
      TTL.courses,
      async () => {
        const params = { classification: CLASSIFICATION[status], limit: 0, offset: 0, sort: 'fullname' };
        const fn = 'core_course_get_enrolled_courses_by_timeline_classification';
        try {
          return await client.call<{ courses?: Array<Record<string, unknown>> }>(fn, params);
        } catch (err) {
          // allincludinghidden is Moodle 3.9+; older sites reject it.
          if (!(err instanceof MoodleError) || status !== 'all') throw err;
          return client.call<{ courses?: Array<Record<string, unknown>> }>(fn, { ...params, classification: 'all' });
        }
      },
      refresh,
    );
    let courses: Course[] = (raw.courses ?? []).map((c) => ({
      id: Number(c.id),
      shortname: String(c.shortname ?? ''),
      fullname: String(c.fullname ?? ''),
      category: typeof c.coursecategory === 'string' ? htmlToText(c.coursecategory) || null : null,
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

  /**
   * A course id, or part of a course's name (D20): saves the model a list_courses call just to turn a
   * name into an id. Matches every word, ignoring case and accents, against full and short names of
   * all the student's courses; one match (or one exact name) wins, otherwise the error lists the
   * candidates so the next call can pick one.
   */
  async resolveCourse(alias: string | undefined, course: number | string, refresh = false): Promise<number> {
    if (typeof course === 'number') return course;
    const q = course.trim();
    if (/^\d+$/.test(q)) return Number(q);
    const site = await this.sites.resolve(alias);
    const fold = (t: string) => t.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/\s+/g, ' ').trim();
    const words = fold(q).split(' ').filter(Boolean);
    const courses = [...(await this.courseIndex(site, refresh)).values()];
    const exact = courses.filter((c) => fold(c.fullname) === fold(q) || fold(c.shortname) === fold(q));
    if (exact.length === 1) return exact[0]!.id;
    const hits = courses.filter((c) => words.every((w) => fold(`${c.fullname} ${c.shortname}`).includes(w)));
    if (hits.length === 1) return hits[0]!.id;
    const list = (cs: typeof courses) => cs.slice(0, 10).map((c) => `[${c.id}] ${c.fullname} (${c.shortname})`).join('; ');
    if (hits.length > 1) throw new ReasonError('ambiguous-course', `Several courses match "${q}": ${list(hits)}. Give the course id.`, true);
    throw new ReasonError('unknown-course', `No course matches "${q}". The student's courses: ${list(courses)}${courses.length > 10 ? '; …' : ''}.`, true);
  }

  async courseContents(alias: string | undefined, courseId: number, opts: { section?: number; includeFiles?: boolean; refresh?: boolean } = {}) {
    const site = await this.sites.resolve(alias);
    const options: Array<{ name: string; value: string | number }> = [];
    if (opts.section !== undefined) options.push({ name: 'sectionnumber', value: opts.section });
    // One section is small, and its contents carry link URLs; the whole-course outline skips them.
    if (opts.section === undefined && !opts.includeFiles) options.push({ name: 'excludecontents', value: 1 });
    const raw = await this.read<unknown>(site, TTL.contents, 'core_course_get_contents', { courseid: courseId, options }, opts.refresh);
    const sections = projectSections(raw, { description: opts.section !== undefined, files: !!opts.includeFiles });
    if (opts.section !== undefined && sections.length === 0) {
      throw new ReasonError('no-such-section', `Course ${courseId} has no section ${opts.section}. Call get_course_contents without section to see the outline.`);
    }
    const course = (await this.courseNames(site)).get(courseId) ?? null;
    return { site, courseId, course, sections };
  }

  async courseItem(alias: string | undefined, cmid: number, refresh = false) {
    const site = await this.sites.resolve(alias);
    const cm = await this.courseModule(site, cmid, refresh);
    const courseId = Number(cm.course);
    const modname = String(cm.modname ?? '');
    const raw = await this.read<Array<Record<string, unknown>>>(
      site,
      TTL.contents,
      'core_course_get_contents',
      { courseid: courseId, options: [{ name: 'cmid', value: cmid }] },
      refresh,
    );
    const section = raw.find((s) => Array.isArray(s.modules) && (s.modules as Array<Record<string, unknown>>).some((m) => Number(m.id) === cmid));
    const mod = (section?.modules as Array<Record<string, unknown>> | undefined)?.find((m) => Number(m.id) === cmid);
    const base = mod
      ? projectItem(mod, { description: true, files: true })
      : { cmid, name: htmlToText(cm.name), type: modname, available: true, dates: [], done: null };

    let intro: string | null = null;
    let content: string | null = null;
    let url: string | null = null;
    let quiz: ReturnType<typeof projectQuiz> | null = null;
    let assignment: ReturnType<typeof projectAssignments>[number] | null = null;
    let introFiles: ReturnType<typeof projectFiles> = [];
    if (modname === 'assign') {
      const a = await this.read<unknown>(site, TTL.assignments, 'mod_assign_get_assignments', { courseids: [courseId] }, refresh);
      assignment = projectAssignments(a, CAP.intro).find((x) => x.cmid === cmid) ?? null;
      intro = assignment?.intro || null;
      introFiles = projectFiles(introFileEntries(findAssignmentRecord(a, cmid)));
    } else if (MODULE_DETAIL[modname]) {
      const detail = await this.read<unknown>(site, TTL.contents, MODULE_DETAIL[modname].fn, { courseids: [courseId] }, refresh);
      const rec = findModuleRecord(detail, modname, cmid);
      introFiles = projectFiles(introFileEntries(rec));
      if (rec) {
        intro = clip(htmlToText(rec.intro), CAP.intro) || null;
        if (modname === 'page') content = clip(htmlToText(rec.content), CAP.page) || null;
        // Not contents[].fileurl: that has the teacher's URL variables filled in, which can include
        // the student's id, username or email (mod/url url_get_full_url). externalurl is the bare link.
        if (modname === 'url' && /^https?:\/\//i.test(String(rec.externalurl ?? ''))) url = String(rec.externalurl);
        if (modname === 'quiz') quiz = projectQuiz(rec);
      }
    }
    const { description, ...item } = base as typeof base & { description?: string };
    const course = (await this.courseNames(site)).get(courseId) ?? null;
    return {
      site,
      item: {
        ...item,
        course_id: courseId,
        course,
        section: section ? htmlToText(section.name) || `Section ${Number(section.section)}` : null,
        description: intro ?? description ?? null,
        url,
        content,
        intro_files: introFiles,
        quiz,
        assignment: assignment && { id: assignment.id, opens: assignment.opens, due: assignment.due, cutoff: assignment.cutoff, max_grade: assignment.max_grade, team: assignment.team },
      },
    };
  }

  async deadlines(alias: string | undefined, opts: { days: number; courseId?: number; includeOverdue: boolean; refresh?: boolean }) {
    const site = await this.sites.resolve(alias);
    // Round to the minute so repeated calls share the cache entry.
    const now = Math.floor(Date.now() / 60_000) * 60;
    const from = opts.includeOverdue ? now - OVERDUE_DAYS * DAY : now;
    const to = now + opts.days * DAY;
    let events: Array<Record<string, unknown>>;
    if (opts.courseId !== undefined) {
      const r = await this.read<{ groupedbycourse?: Array<{ courseid: number; events?: Array<Record<string, unknown>> }> }>(
        site,
        TTL.deadlines,
        'core_calendar_get_action_events_by_courses',
        { courseids: [opts.courseId], timesortfrom: from, timesortto: to, limitnum: DEADLINE_LIMIT },
        opts.refresh,
      );
      events = (r.groupedbycourse ?? []).flatMap((g) => g.events ?? []);
    } else {
      const r = await this.read<{ events?: Array<Record<string, unknown>> }>(
        site,
        TTL.deadlines,
        'core_calendar_get_action_events_by_timesort',
        { timesortfrom: from, timesortto: to, limitnum: DEADLINE_LIMIT },
        opts.refresh,
      );
      events = r.events ?? [];
    }
    const deadlines: Deadline[] = events.map(projectEvent).sort((a, b) => a.due_ts - b.due_ts);
    return { site, from, to, deadlines, truncated: events.length >= DEADLINE_LIMIT };
  }

  async assignments(alias: string | undefined, courseId?: number, refresh = false) {
    const site = await this.sites.resolve(alias);
    const ids = courseId !== undefined ? [courseId] : (await this.listCourses(site.alias, 'current')).courses.map((c) => c.id);
    if (ids.length === 0) return { site, assignments: [] };
    const raw = await this.read<unknown>(site, TTL.assignments, 'mod_assign_get_assignments', { courseids: [...ids].sort((a, b) => a - b) }, refresh);
    return { site, assignments: projectAssignments(raw) };
  }

  async submissionStatus(alias: string | undefined, ref: { assignmentId?: number; cmid?: number }, refresh = false) {
    const site = await this.sites.resolve(alias);
    let assignId = ref.assignmentId;
    if (assignId === undefined) {
      if (ref.cmid === undefined) throw new ReasonError('missing-assignment-ref', 'Give assignment_id (from list_assignments) or cmid (from deadlines or course contents).');
      const cm = await this.moduleInfo(site, ref.cmid, refresh);
      if (cm.modname !== 'assign') throw new ReasonError('not-an-assignment', `Item ${ref.cmid} is a ${cm.modname}, not an assignment. Use get_course_item for it.`);
      assignId = cm.instance;
    }
    // No userid: Moodle then answers for the signed-in student only.
    const raw = await this.read<unknown>(site, TTL.grades, 'mod_assign_get_submission_status', { assignid: assignId }, refresh);
    const status = projectSubmissionStatus(raw);
    // download_file needs the cmid; look it up (cached list) only when there is a file to fetch.
    let cmid = ref.cmid ?? null;
    if (cmid === null && (status.files.length || status.feedback?.files.length)) {
      cmid = (await this.assignments(site.alias)).assignments.find((a) => a.id === assignId)?.cmid ?? null;
    }
    return { site, assignmentId: assignId, cmid, status };
  }

  async grades(alias: string | undefined, courseId?: number, refresh = false) {
    const site = await this.sites.resolve(alias);
    const names = await this.courseNames(site);
    if (courseId === undefined) {
      const raw = await this.read<unknown>(site, TTL.grades, 'gradereport_overview_get_course_grades', {}, refresh);
      const courses = projectOverviewGrades(raw).map((g) => ({ ...g, course: names.get(g.course_id) ?? null }));
      return { site, courseId: null, course: null, courses, items: null };
    }
    // userid must be explicit: 0 asks for every student's grades, which Moodle refuses.
    const userid = await this.ownUserId(site);
    const raw = await this.read<unknown>(site, TTL.grades, 'gradereport_user_get_grade_items', { courseid: courseId, userid }, refresh);
    return { site, courseId, course: names.get(courseId) ?? null, courses: null, items: projectGradeItems(raw) };
  }

  /**
   * Counts-only shape of the student's current courses (src/shape.ts), to build a benchmark site
   * of the same size. Read-only, fresh from Moodle, rate-limited like every other call.
   */
  async shape(alias?: string): Promise<SiteShape> {
    const site = await this.sites.resolve(alias);
    const info = await this.siteInfo(site, true);
    const userid = await this.ownUserId(site);
    const raw = await this.read<{ courses?: Array<Record<string, unknown>> }>(
      site,
      TTL.courses,
      'core_course_get_enrolled_courses_by_timeline_classification',
      { classification: CLASSIFICATION.current, limit: 0, offset: 0, sort: 'fullname' },
      true,
    );
    return measureShape((fn, params) => this.read(site, TTL.contents, fn, params, true), raw.courses ?? [], userid, info.release);
  }

  // ---- files ---------------------------------------------------------------------------------

  /**
   * Finds one file by the name a listing tool printed, in one area of one activity. The download
   * URL comes only from Moodle's own listing (cached or fresh), never from tool input.
   */
  async fileRef(alias: string | undefined, ref: { cmid: number; file: string; area: FileArea }, refresh = false) {
    const site = await this.sites.resolve(alias);
    const cm = await this.moduleInfo(site, ref.cmid, refresh);
    const courseId = cm.course;
    const modname = cm.modname;
    let entries: Array<Record<string, unknown>> = [];
    if (ref.area === 'content') {
      // The whole course, under the same cache key as get_course_contents with include_files: the
      // listing the model just read, or one fetch for every file of the course (D23).
      const modules = (raw: Array<Record<string, unknown>>) => raw.flatMap((s) => (Array.isArray(s.modules) ? (s.modules as Array<Record<string, unknown>>) : []));
      let mod = modules(await this.read<Array<Record<string, unknown>>>(site, TTL.contents, 'core_course_get_contents', { courseid: courseId, options: [] }, refresh)).find(
        (m) => Number(m.id) === ref.cmid,
      );
      // Not in the course listing (hidden from it): ask for that one activity, as before.
      mod ??= modules(
        await this.read<Array<Record<string, unknown>>>(site, TTL.contents, 'core_course_get_contents', { courseid: courseId, options: [{ name: 'cmid', value: ref.cmid }] }, refresh),
      ).find((m) => Number(m.id) === ref.cmid);
      // Listed but closed to the student (hidden, or locked by a restriction): say so, as the module lookup did.
      if (mod && mod.uservisible === false) throw this.unavailable(site, ref.cmid, 'it is listed but not open to this account.');
      entries = Array.isArray(mod?.contents) ? (mod.contents as Array<Record<string, unknown>>) : [];
    } else if (ref.area === 'intro') {
      if (modname === 'assign') {
        const a = await this.read<unknown>(site, TTL.assignments, 'mod_assign_get_assignments', { courseids: [courseId] }, refresh);
        entries = introFileEntries(findAssignmentRecord(a, ref.cmid));
      } else if (MODULE_DETAIL[modname]) {
        const detail = await this.read<unknown>(site, TTL.contents, MODULE_DETAIL[modname].fn, { courseids: [courseId] }, refresh);
        entries = introFileEntries(findModuleRecord(detail, modname, ref.cmid));
      }
    } else {
      if (modname !== 'assign') throw new ReasonError('area-not-for-module', `Item ${ref.cmid} is a ${modname}, not an assignment: it has no ${ref.area} files. Use area "content" or "intro".`);
      const raw = await this.read<unknown>(site, TTL.grades, 'mod_assign_get_submission_status', { assignid: Number(cm.instance) }, refresh);
      entries = ref.area === 'submission' ? submissionFileEntries(raw) : feedbackFileEntries(raw);
    }
    const listed = entries.filter(isListedFile);
    // Compare in one Unicode form: some sites store accented names decomposed (NFD), while a
    // client types them composed (NFC); the two look identical but differ byte for byte.
    const wanted = ref.file.normalize('NFC');
    const matches = listed.filter((f) => fileName(f).normalize('NFC') === wanted);
    if (new Set(matches.map((f) => String(f.fileurl))).size > 1) {
      throw new ReasonError('ambiguous-file-name', `Several different files are named "${ref.file}" in item ${ref.cmid} (area "${ref.area}"), so this tool cannot tell them apart. Open them in Moodle instead.`);
    }
    const entry = matches[0];
    if (!entry) {
      const names = listed.map(fileName);
      const where = `item ${ref.cmid} (area "${ref.area}")`;
      throw new ReasonError('file-not-listed', 
        names.length
          ? `No file named "${ref.file}" in ${where}. Files there: ${names.slice(0, 20).map((n) => `"${n}"`).join(', ')}${names.length > 20 ? ', …' : ''}.`
          : `There are no files in ${where}. The listing tools (get_course_item, get_submission_status) show each file with its area.`,
        names.length > 0,
      );
    }
    return { site, courseId, entry };
  }

  /** Checks shared by download_file and read_file, before any file request. */
  private async downloadable(site: Site, entry: Record<string, unknown>): Promise<void> {
    if (!(await this.siteInfo(site)).downloadfiles) {
      throw new ReasonError('downloads-disabled', `${site.alias} does not allow downloading files through the Moodle app, so this tool cannot fetch them. Open the file in Moodle instead.`);
    }
    if (entry.isexternalfile === true || entry.isexternalfile === 1) {
      throw new ReasonError('external-file', 'That file is stored in an external repository, not in Moodle; open it in Moodle instead.');
    }
    if (typeof entry.fileurl !== 'string' || !entry.fileurl) throw new ReasonError('no-file-url', 'Moodle listed that file without a download address.');
  }

  /**
   * The text of one listed PDF, page by page. The whole file is extracted once (in a worker) and the
   * page texts are cached for 10 minutes, so later windows need no new download. Bytes are not kept.
   */
  /** Listing checks, format and cache key shared by readFile and pageImages. */
  private async readable(alias: string | undefined, ref: { cmid: number; file: string; area: FileArea }) {
    const { site, entry } = await this.fileRef(alias, ref);
    await this.downloadable(site, entry);
    const name = fileName(entry);
    const kind = docKind(name, typeof entry.mimetype === 'string' ? entry.mimetype : '');
    const size = typeof entry.filesize === 'number' && entry.filesize >= 0 ? entry.filesize : null;
    if (size !== null && size > READ_MAX_BYTES) {
      throw new ReasonError('over-read-limit', `The file is ${(size / 1_048_576).toFixed(1)} MB; read_file reads files up to ${READ_MAX_BYTES / 1_048_576} MB. Use download_file instead.`);
    }
    const key = `${site.wwwroot}|read|${String(entry.fileurl)}|${String(entry.timemodified)}|${String(size)}`;
    return { site, entry, name, kind, key, client: await this.client(site) };
  }

  /** The whole file in one buffer (never three copies of a 64 MB file at once). */
  private async fileBytes(client: MoodleClient, fileurl: string): Promise<Uint8Array> {
    const chunks: Uint8Array[] = [];
    let size = 0;
    try {
      await client.download(fileurl, {
        maxBytes: READ_MAX_BYTES,
        write: (c) => {
          chunks.push(c);
          size += c.byteLength;
        },
      });
    } catch (err) {
      // The listing gave no size, or a wrong one.
      if (err instanceof FileTooLargeError) throw new ReasonError('over-read-limit', `The file is over the ${READ_MAX_BYTES / 1_048_576} MB that read_file reads. Use download_file instead.`);
      throw err;
    }
    const bytes = new Uint8Array(size);
    let at = 0;
    for (const c of chunks.splice(0)) {
      bytes.set(c, at);
      at += c.byteLength;
    }
    return bytes;
  }

  /**
   * The text of one listed file, unit by unit. The whole file is extracted once (in a worker) and
   * the texts are cached for 10 minutes. The bytes are kept (at most two files) only for a PDF or a
   * PowerPoint file with pages or slides to show as images, so those can be made without a new download.
   */
  async readFile(alias: string | undefined, ref: { cmid: number; file: string; area: FileArea }) {
    const { site, entry, name, kind, key, client } = await this.readable(alias, ref);
    // The cached load is shared by concurrent callers, so it takes no single caller's cancel signal.
    const pages = await this.forgetListingIfGone(site, () => this.readCache.get(key, TTL.contents, async (): Promise<ReadPage[]> => {
      const started = Date.now();
      const bytes = await this.fileBytes(client, String(entry.fileurl));
      // The worker gets its own copy only when the bytes may be needed again for page images.
      const raw = await extract(kind, bytes, {}, IMAGE_KINDS.has(kind));
      if (IMAGE_KINDS.has(kind) && raw.some((p) => p.kind === 'image_only' || p.kind === 'extraction_gap')) await this.bytesCache.get(key, TTL.contents, async () => bytes);
      // PDF text needs the accent and whitespace clean-up; Office and text files keep their layout
      // (indentation in code, tabs), only normalised to NFC.
      const texts = kind === 'pdf' ? recombineAccents(raw.map((p) => p.text)).map(cleanPage) : raw.map((p) => trimLineEnds(p.text.normalize('NFC')));
      const out = raw.map((p, i) => ({ text: texts[i]!, kind: p.kind, garbled: p.kind === 'text' && isGarbled(texts[i]!), cut: p.cut, label: p.label }));
      // Counts and timings only: never the name, the URL or any text.
      log('info', `read: ${out.length} pages, ${texts.reduce((n, t) => n + t.length, 0)} chars in ${Date.now() - started} ms`);
      return out;
    }));
    return { site, name, kind, pages };
  }

  /**
   * JPEGs of image-only PDF pages or PowerPoint slides; the PDF pages in `render` are drawn whole
   * (read_file attaches at most three per call).
   */
  async pageImages(alias: string | undefined, ref: { cmid: number; file: string; area: FileArea }, pages: number[], render: number[] = []) {
    const { site, entry, kind, key, client } = await this.readable(alias, ref);
    if (!IMAGE_KINDS.has(kind) || !pages.length) return [];
    const found = new Map<number, PageImage>();
    for (const n of pages) {
      const hit = this.imageCache.peek<PageImage>(`${key}|${n}`);
      if (hit) found.set(n, await hit);
    }
    const todo = pages.filter((n) => !found.has(n));
    const remember = (i: PageImage) => {
      found.set(i.page, i);
      void this.imageCache.get(`${key}|${i.page}`, TTL.contents, async () => i, true);
    };
    if (todo.length) {
      const started = Date.now();
      const bytes = await this.forgetListingIfGone(site, () => this.bytesCache.get(key, TTL.contents, () => this.fileBytes(client, String(entry.fileurl))));
      let made: PageImage[];
      try {
        made = await extractPageImages(kind as ImageKind, bytes, todo, render.filter((n) => todo.includes(n)));
      } catch (err) {
        // A timeout or crash: these pages have no image for the next 10 minutes, not another 30 s each call.
        for (const page of todo) remember({ page, error: 'no_image' });
        throw err;
      }
      made.forEach(remember);
      const sizes = made.map((i) => ('jpeg' in i ? i.jpeg.length : 0));
      log('info', `page images: ${sizes.filter(Boolean).length}/${todo.length}, ${sizes.reduce((a, b) => a + b, 0)} bytes in ${Date.now() - started} ms`);
    }
    return pages.map((page): PageImage => found.get(page) ?? { page, error: 'no_image' });
  }

  /** Saves one listed file to the download folder. Never overwrites; returns where it went. */
  /**
   * `callBudget`: bytes this download_file call may still save (D23's per-call cap). A listed size
   * over it is refused before any request; an unlisted file is stopped at it.
   */
  async downloadFile(alias: string | undefined, ref: { cmid: number; file: string; area: FileArea }, signal?: AbortSignal, callBudget = Infinity) {
    const settings = downloadSettings();
    const { site, courseId, entry } = await this.fileRef(alias, ref);
    await this.downloadable(site, entry);
    const size = typeof entry.filesize === 'number' && entry.filesize >= 0 ? entry.filesize : null;
    const limitMb = Math.round(settings.maxBytes / 1_048_576);
    if (size !== null && size > settings.maxBytes) {
      throw new ReasonError('over-download-limit', `The file is ${(size / 1_048_576).toFixed(1)} MB, over the ${limitMb} MB limit (change it in the extension settings). Nothing was saved.`);
    }
    if (size !== null && size > callBudget) {
      throw new ReasonError('over-call-limit', `The file is ${(size / 1_048_576).toFixed(1)} MB, more than this call may still save. Nothing was saved; ask for it in another call.`);
    }
    const modified = typeof entry.timemodified === 'number' && entry.timemodified > 0 ? entry.timemodified : null;
    const course = (await this.courseIndex(site)).get(courseId)?.shortname || `course-${courseId}`;
    const name = fileName(entry);
    const client = await this.client(site);
    const started = Date.now();
    return this.forgetListingIfGone(site, async () => {
      const saved = await saveDownload({
        root: settings.dir,
        createRoot: settings.isDefault,
        segments: { course, file: name, mimetype: typeof entry.mimetype === 'string' ? entry.mimetype : null },
        size,
        modified,
        origin: new URL(site.wwwroot).origin,
        fetch: (write) => client.download(String(entry.fileurl), { maxBytes: Math.min(settings.maxBytes, callBudget), write, signal }),
      });
      // Sizes and timings only: never the path, the URL or the token.
      log('info', `download: ${saved.already ? 'already present' : `${saved.bytes} bytes in ${Date.now() - started} ms`}`);
      return { site, name, ...saved };
    });
  }

  /** A 404 means the listing is stale: forget it so the next listing call asks Moodle again. */
  private async forgetListingIfGone<T>(site: Site, body: () => Promise<T>): Promise<T> {
    try {
      return await body();
    } catch (err) {
      if (err instanceof FileGoneError) {
        this.cache.clearPrefix(`${site.wwwroot}|core_course_get_contents|`);
        this.cache.clearPrefix(`${site.wwwroot}|mod_`);
      }
      throw err;
    }
  }

  // ---- internals -----------------------------------------------------------------------------

  private async fetchSiteInfo(client: MoodleClient): Promise<{ info: SiteInfo; userid: number }> {
    const r = await client.call<Record<string, unknown>>('core_webservice_get_site_info');
    return {
      info: {
        sitename: String(r.sitename ?? ''),
        release: String(r.release ?? ''),
        lang: String(r.lang ?? ''),
        fullname: String(r.fullname ?? ''),
        downloadfiles: Boolean(r.downloadfiles),
      },
      userid: Number(r.userid),
    };
  }

  private async siteInfoWith(site: Site, token: string): Promise<SiteInfo> {
    const client = new MoodleClient(site.wwwroot, token, { fetch: this.fetch, limiter: this.limiter(site) });
    return (await this.fetchSiteInfo(client)).info;
  }

  /** One cached, allow-listed REST call. The cache key is the site, the function and its parameters. */
  private async read<T>(site: Site, ttl: number, fn: string, params: Record<string, unknown>, refresh = false): Promise<T> {
    const client = await this.client(site);
    const data = await this.cache.get(`${site.wwwroot}|${fn}|${JSON.stringify(params)}`, ttl, () => client.call<T>(fn, params), refresh);
    this.learnModules(site, fn, params, data);
    return data;
  }

  /** Fills cmIndex from listings the tools fetch anyway. */
  private learnModules(site: Site, fn: string, params: Record<string, unknown>, data: unknown): void {
    const put = (cmid: unknown, course: unknown, modname: unknown, instance: unknown) => {
      if (Number(cmid) > 0 && Number(course) > 0 && typeof modname === 'string') {
        this.cmIndex.set(`${site.wwwroot}|${Number(cmid)}`, { course: Number(course), modname, instance: Number(instance) || 0 });
      }
    };
    if (fn === 'core_course_get_contents' && Array.isArray(data)) {
      for (const section of data as Array<Record<string, unknown>>) {
        for (const m of Array.isArray(section.modules) ? (section.modules as Array<Record<string, unknown>>) : []) put(m.id, params.courseid, m.modname, m.instance);
      }
    } else if (fn === 'mod_assign_get_assignments') {
      for (const c of Array.isArray((data as Record<string, unknown> | null)?.courses) ? ((data as Record<string, unknown>).courses as Array<Record<string, unknown>>) : []) {
        for (const a of Array.isArray(c.assignments) ? (c.assignments as Array<Record<string, unknown>>) : []) put(a.cmid, a.course ?? c.id, 'assign', a.id);
      }
    }
  }

  /** Course, type and instance of one activity: from cmIndex when a listing showed it, else one lookup. */
  private async moduleInfo(site: Site, cmid: number, refresh = false): Promise<{ course: number; modname: string; instance: number }> {
    const known = refresh ? undefined : this.cmIndex.get(`${site.wwwroot}|${cmid}`);
    // An assignment's instance is its id (needed for its submission); never guess it.
    if (known && (known.modname !== 'assign' || known.instance > 0)) return known;
    const cm = await this.courseModule(site, cmid, refresh);
    return { course: Number(cm.course), modname: String(cm.modname ?? ''), instance: Number(cm.instance) };
  }

  /** Moodle refuses a hidden or restricted activity with a bare "cannot access"; say what that means. */
  private async courseModule(site: Site, cmid: number, refresh = false): Promise<Record<string, unknown>> {
    try {
      const { cm } = await this.read<{ cm: Record<string, unknown> }>(site, TTL.contents, 'core_course_get_course_module', { cmid }, refresh);
      return cm;
    } catch (err) {
      if (!(err instanceof MoodleError)) throw err;
      throw this.unavailable(site, cmid, `Moodle said: ${err.message}`);
    }
  }

  private unavailable(site: Site, cmid: number, why: string): ReasonError {
    return new ReasonError(
      'item-unavailable',
      `Item ${cmid} is not available to this account on ${site.alias}: it may not exist, be hidden, or still be locked by a ` +
        `restriction (shown as "not available yet" in get_course_contents). ${why}`,
      why.startsWith('Moodle said'),
    );
  }

  /** course id → full name, over every enrolment (past ones too: grades outlive the course). */
  private async courseNames(site: Site): Promise<Map<number, string>> {
    return new Map([...(await this.courseIndex(site))].map(([id, c]) => [id, c.fullname]));
  }

  private async courseIndex(site: Site, refresh = false): Promise<Map<number, Course>> {
    const { courses } = await this.listCourses(site.alias, 'all', undefined, refresh);
    return new Map(courses.map((c) => [c.id, c]));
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
    this.readCache.clearPrefix(`${site.wwwroot}|`);
    this.bytesCache.clearPrefix(`${site.wwwroot}|`);
    this.imageCache.clearPrefix(`${site.wwwroot}|`);
    for (const key of this.cmIndex.keys()) if (key.startsWith(`${site.wwwroot}|`)) this.cmIndex.delete(key);
  }
}
