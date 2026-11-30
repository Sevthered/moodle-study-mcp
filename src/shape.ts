import { MODULE_DETAIL } from './study/project.js';

/**
 * The shape of a Moodle site as one student sees it — counts, lengths, sizes, types and day
 * offsets only. No names, ids, text, URLs or exact dates, so it can be kept and shared to build a
 * synthetic site of the same size for benchmarks (`smoke --shape`, bench/).
 */

export const SHAPE_VERSION = 1;

export interface FileShape {
  type: string;
  bytes: number;
  mime: string | null;
}

export interface ModuleShape {
  mod: string;
  name_len: number;
  description_len: number;
  visible: boolean;
  restricted: boolean;
  dates: number;
  files: FileShape[];
  /** Length of the intro (and page content / book chapters) from the module-detail function. */
  detail_len: number | null;
}

export interface CourseShape {
  fullname_len: number;
  summary_len: number;
  /** False when Moodle listed the course but refused its contents. */
  accessible: boolean;
  sections: Array<{ name_len: number; summary_len: number; modules: ModuleShape[] }>;
  assignments: Array<{ intro_len: number; intro_files: number; due_in_days: number | null }>;
  grade_items: number;
}

export interface SiteShape {
  shape: number;
  moodle_major: string;
  courses: CourseShape[];
  /** Calendar action events from 30 days ago to 60 days ahead: day offset from now and module type. */
  events: Array<{ in_days: number; mod: string }>;
  overview_grades: number;
}

type Raw = Record<string, unknown>;
export type ShapeReader = (fn: string, params: Record<string, unknown>) => Promise<unknown>;

const DAY = 86_400;
const arr = (v: unknown): Raw[] => (Array.isArray(v) ? (v as Raw[]) : []);
const len = (v: unknown): number => (typeof v === 'string' ? v.length : 0);
const days = (ts: unknown, now: number): number | null => (typeof ts === 'number' && ts > 0 ? Math.round((ts - now) / DAY) : null);
/**
 * Moodle core activity types (4.5) and content entry types pass; a site's own plugins (which can
 * point at the institution) become "other".
 */
const CORE_TYPES = new Set([
  'assign', 'bigbluebuttonbn', 'book', 'chat', 'choice', 'data', 'feedback', 'folder', 'forum', 'glossary', 'h5pactivity', 'imscp',
  'label', 'lesson', 'lti', 'page', 'qbank', 'quiz', 'resource', 'scorm', 'subsection', 'survey', 'url', 'wiki', 'workshop',
  'file', 'content',
]);
const modType = (v: unknown): string => (typeof v === 'string' && CORE_TYPES.has(v) ? v : 'other');
const mime = (v: unknown): string | null => (typeof v === 'string' && /^[a-z]+\/[a-z0-9.+-]{1,80}$/i.test(v) ? v.toLowerCase() : null);

export async function measureShape(read: ShapeReader, courses: Raw[], userid: number, release: string, now = Math.floor(Date.now() / 1000)): Promise<SiteShape> {
  const ids = courses.map((c) => Number(c.id)).sort((a, b) => a - b);

  // Module-detail lengths, one call per module type for all courses at once.
  const detail = new Map<number, number>();
  if (ids.length) {
    for (const [mod, spec] of Object.entries(MODULE_DETAIL)) {
      try {
        const raw = await read(spec.fn, { courseids: ids });
        const list = spec.list === null ? arr(raw) : arr((raw as Raw | null)?.[spec.list]);
        for (const r of list) {
          const extra = mod === 'page' ? len(r.content) : 0;
          detail.set(Number(r[spec.cmidField]), len(r.intro) + extra);
        }
      } catch {
        /* a site may lack a module type: its lengths stay unknown */
      }
    }
  }

  const assignRaw = ids.length ? ((await read('mod_assign_get_assignments', { courseids: ids })) as Raw) : {};
  const assignByCourse = new Map<number, Raw[]>(arr(assignRaw.courses).map((c) => [Number(c.id), arr(c.assignments)]));

  const out: CourseShape[] = [];
  for (const course of courses) {
    const id = Number(course.id);
    let sections: Raw[];
    let accessible = true;
    try {
      sections = arr(await read('core_course_get_contents', { courseid: id }));
    } catch {
      // Listed but closed to the student (e.g. not yet open): keep it as a course with no contents.
      sections = [];
      accessible = false;
    }
    let gradeItems = 0;
    try {
      const g = (await read('gradereport_user_get_grade_items', { courseid: id, userid })) as Raw;
      gradeItems = arr(arr(g.usergrades)[0]?.gradeitems).length;
    } catch {
      /* grades hidden in this course */
    }
    out.push({
      fullname_len: len(course.fullname),
      summary_len: len(course.summary),
      accessible,
      sections: sections.map((s) => ({
        name_len: len(s.name),
        summary_len: len(s.summary),
        modules: arr(s.modules).map((m) => ({
          mod: modType(m.modname),
          name_len: len(m.name),
          description_len: len(m.description),
          visible: m.uservisible !== false,
          restricted: len(m.availabilityinfo) > 0,
          dates: arr(m.dates).length,
          files: arr(m.contents).map((f) => ({
            type: modType(f.type),
            bytes: typeof f.filesize === 'number' ? Math.round(f.filesize / 1024) * 1024 : 0,
            mime: mime(f.mimetype),
          })),
          detail_len: detail.get(Number(m.id)) ?? null,
        })),
      })),
      assignments: (assignByCourse.get(id) ?? []).map((a) => ({
        intro_len: len(a.intro),
        intro_files: arr(a.introattachments).length + arr(a.introfiles).length,
        due_in_days: days(a.duedate, now),
      })),
      grade_items: gradeItems,
    });
  }

  const ev = (await read('core_calendar_get_action_events_by_timesort', { timesortfrom: now - 30 * DAY, timesortto: now + 60 * DAY, limitnum: 50 })) as Raw;
  let overview = 0;
  try {
    overview = arr(((await read('gradereport_overview_get_course_grades', {})) as Raw).grades).length;
  } catch {
    /* overview report disabled */
  }

  return {
    shape: SHAPE_VERSION,
    moodle_major: /^\d+\.\d+/.exec(release)?.[0] ?? 'unknown',
    courses: out,
    events: arr(ev.events).map((e) => ({ in_days: days(e.timesort, now) ?? 0, mod: modType(e.modulename) })),
    overview_grades: overview,
  };
}
