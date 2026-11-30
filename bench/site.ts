/**
 * Serves a generated Dataset (bench/generate.ts) as a Moodle REST + pluginfile endpoint on
 * 127.0.0.1, for the benchmark. Only what the server's allow-listed functions need; no login
 * pages (the benchmark passes the token through MOODLE_TOKEN + MOODLE_URL). Counts every call.
 */
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { generate, TOKEN, USER_ID, type Dataset } from './generate.ts';
import type { SiteShape } from '../src/shape.ts';

export interface BenchSite {
  wwwroot: string;
  data: Dataset;
  /** Moodle function → call count, plus "pluginfile". */
  calls: Map<string, number>;
  close(): Promise<void>;
}

type Raw = Record<string, unknown>;

function listParam(params: URLSearchParams, name: string): number[] {
  return [...params.entries()].filter(([k]) => new RegExp(`^${name}\\[\\d+\\]$`).test(k)).map(([, v]) => Number(v));
}
function optionParams(params: URLSearchParams): Record<string, string> {
  const out: Record<string, string> = {};
  for (let i = 0; params.has(`options[${i}][name]`); i++) out[params.get(`options[${i}][name]`)!] = params.get(`options[${i}][value]`) ?? '';
  return out;
}

const DETAIL_LIST: Record<string, string | null> = {
  mod_page_get_pages_by_courses: 'pages', mod_resource_get_resources_by_courses: 'resources', mod_folder_get_folders_by_courses: 'folders',
  mod_url_get_urls_by_courses: 'urls', mod_label_get_labels_by_courses: 'labels', mod_book_get_books_by_courses: 'books',
  mod_quiz_get_quizzes_by_courses: 'quizzes', mod_forum_get_forums_by_courses: null,
};

export async function startBenchSite(shape: SiteShape, opts: { seed?: number; now?: number; port?: number } = {}): Promise<BenchSite> {
  const calls = new Map<string, number>();
  const count = (fn: string) => calls.set(fn, (calls.get(fn) ?? 0) + 1);
  let data: Dataset | null = null;
  let wwwroot = '';

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    const p = url.pathname.replace(/^\/moodle/, '');
    const body = await new Promise<string>((r) => {
      let b = '';
      req.on('data', (c) => (b += c));
      req.on('end', () => r(b));
    });
    const json = (status: number, payload: unknown) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(payload));
    };
    const params = new URLSearchParams(body);
    const ds = data!;

    if (p === '/lib/ajax/service-nologin.php') {
      // tool_mobile_get_public_config, so `add-site` works against the bench site.
      return json(200, [{ error: false, data: { wwwroot: wwwroot, httpswwwroot: wwwroot, sitename: 'Bench University', typeoflogin: 2, launchurl: `${wwwroot}/admin/tool/mobile/launch.php`, enablewebservices: 1, enablemobilewebservice: 1, maintenanceenabled: 0 } }]);
    }
        if (p.startsWith('/webservice/pluginfile.php/')) {
      count('pluginfile');
      if (req.method !== 'POST' || params.get('token') !== TOKEN) return json(200, { error: 'error', errorcode: 'invalidtoken' });
      const file = ds.files.get(decodeURIComponent(p.slice('/webservice/pluginfile.php/'.length)));
      if (!file) {
        res.writeHead(404, { 'content-type': 'text/html' });
        return res.end('<p>Not found</p>');
      }
      res.writeHead(200, { 'content-type': file.mimetype, 'content-length': String(file.bytes.length), 'content-disposition': 'attachment' });
      return res.end(file.bytes);
    }
    if (p !== '/webservice/rest/server.php') {
      res.writeHead(404);
      return res.end();
    }

    const fn = params.get('wsfunction') ?? '';
    count(fn);
    if (params.get('wstoken') !== TOKEN) return json(200, { exception: 'moodle_exception', errorcode: 'invalidtoken', message: 'Invalid token - token not found' });
    const exception = (errorcode: string, message: string) => json(200, { exception: 'moodle_exception', errorcode, message });
    const course = (id: number) => ds.courses.find((c) => c.id === id);

    switch (fn) {
      case 'core_webservice_get_site_info':
        return json(200, { sitename: 'Bench University', release: '4.5.10+ (Build: 20260320)', lang: 'en', fullname: 'Bench Student', username: 'bench', userid: USER_ID, downloadfiles: 1, functions: [] });
      case 'core_course_get_enrolled_courses_by_timeline_classification': {
        const cls = params.get('classification');
        const list = cls === 'past' || cls === 'future' ? [] : ds.courses;
        return json(200, {
          courses: list.map((c) => ({ id: c.id, shortname: c.shortname, fullname: c.fullname, summary: c.summary, coursecategory: 'Engineering', startdate: ds.now - 60 * 86400, enddate: ds.now + 120 * 86400, progress: 40, hasprogress: true })),
          nextoffset: list.length,
        });
      }
      case 'core_course_get_contents': {
        const c = course(Number(params.get('courseid')));
        if (!c || !c.accessible) return exception('requireloginerror', 'Course or activity not accessible.');
        const o = optionParams(params);
        let sections = c.sections;
        if (o.sectionnumber !== undefined) sections = sections.filter((s) => String(s.section) === o.sectionnumber);
        if (o.cmid !== undefined) sections = sections.map((s) => ({ ...s, modules: (s.modules as Raw[]).filter((m) => String(m.id) === o.cmid) }));
        if (o.excludecontents === '1') sections = sections.map((s) => ({ ...s, modules: (s.modules as Raw[]).map(({ contents: _c, ...m }) => m) }));
        return json(200, sections);
      }
      case 'core_course_get_course_module': {
        const cm = ds.cms.get(Number(params.get('cmid')));
        if (!cm) return exception('invalidrecord', 'Can not find data record in database.');
        if (!course(cm.course as number)?.accessible) return exception('requireloginerror', 'Course or activity not accessible.');
        return json(200, { cm, warnings: [] });
      }
      case 'core_calendar_get_action_events_by_timesort':
      case 'core_calendar_get_action_events_by_courses': {
        const from = Number(params.get('timesortfrom') ?? 0);
        const to = params.has('timesortto') ? Number(params.get('timesortto')) : Infinity;
        const limit = Number(params.get('limitnum') ?? 20);
        const events = ds.events.filter((e) => (e.timesort as number) >= from && (e.timesort as number) <= to).slice(0, limit);
        if (fn === 'core_calendar_get_action_events_by_timesort') return json(200, { events, firstid: events[0]?.id ?? 0, lastid: events.at(-1)?.id ?? 0 });
        const ids = listParam(params, 'courseids');
        return json(200, { groupedbycourse: ids.map((courseid) => ({ courseid, events: events.filter((e) => (e.course as Raw).id === courseid) })) });
      }
      case 'mod_assign_get_assignments': {
        const ids = listParam(params, 'courseids');
        return json(200, { courses: ds.courses.filter((c) => ids.includes(c.id)).map((c) => ({ id: c.id, fullname: c.fullname, shortname: c.shortname, assignments: c.assignments })), warnings: [] });
      }
      case 'mod_assign_get_submission_status': {
        const s = ds.submissions.get(Number(params.get('assignid')));
        return s ? json(200, s) : exception('invalidrecord', 'Can not find data record in database.');
      }
      case 'gradereport_overview_get_course_grades':
        return json(200, { grades: ds.courses.filter((c) => c.gradeItems.length).map((c) => ({ courseid: c.id, grade: c.total.grade, rawgrade: c.total.raw === null ? null : String(c.total.raw) })), warnings: [] });
      case 'gradereport_user_get_grade_items': {
        if (params.get('userid') !== String(USER_ID)) return exception('nopermissions', 'Sorry, but you do not currently have permissions to do that.');
        const c = course(Number(params.get('courseid')));
        if (!c) return exception('invalidrecord', 'Can not find data record in database.');
        return json(200, { usergrades: [{ courseid: c.id, userid: USER_ID, userfullname: 'Bench Student', maxdepth: 2, gradeitems: c.gradeItems }], warnings: [] });
      }
    }
    if (fn in DETAIL_LIST) {
      const ids = listParam(params, 'courseids');
      const recs = (ds.detail.get(fn) ?? []).filter((r) => ids.includes(r.course as number));
      const key = DETAIL_LIST[fn];
      return json(200, key === null || key === undefined ? recs : { [key]: recs, warnings: [] });
    }
    return exception('servicenotavailable', `Unknown function ${fn}`);
  });

  await new Promise<void>((r) => server.listen(opts.port ?? 0, '127.0.0.1', r));
  const { port } = server.address() as AddressInfo;
  wwwroot = `http://127.0.0.1:${port}/moodle`;
  data = generate(shape, { wwwroot, seed: opts.seed, now: opts.now });
  return {
    wwwroot,
    data,
    calls,
    close: () =>
      new Promise((r) => {
        server.closeAllConnections();
        server.close(() => r());
      }),
  };
}
