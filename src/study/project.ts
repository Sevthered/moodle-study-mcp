/**
 * Pure projections from raw Moodle responses to the fields a tool returns. Field allow-list, not a
 * deny-list: anything not named here never leaves the server (D9 — no user ids, no classmates, no
 * graders' ids, no file URLs that would need the token).
 */
import { clip, htmlToText, isoLocal } from '../text.js';

type Raw = Record<string, unknown>;
const arr = (v: unknown): Raw[] => (Array.isArray(v) ? (v.filter((x) => x && typeof x === 'object') as Raw[]) : []);
const str = (v: unknown): string => (typeof v === 'string' ? v : v === null || v === undefined ? '' : String(v));
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const pos = (v: unknown): number | null => {
  const n = num(v);
  return n !== null && n > 0 ? n : null;
};

/** Text caps (characters). Lists stay short; single-item views get more room. */
export const CAP = { listIntro: 300, summary: 3000, description: 2000, intro: 8000, page: 30000, feedback: 4000, onlineText: 4000 } as const;

// ---- files -----------------------------------------------------------------------------------

export interface FileInfo {
  name: string;
  size: number | null;
  mimetype: string | null;
  modified: string | null;
}

export function projectFiles(files: unknown): FileInfo[] {
  return arr(files)
    .filter((f) => str(f.type) !== 'url')
    .map((f) => ({
      name: `${str(f.filepath) && str(f.filepath) !== '/' ? str(f.filepath).replace(/^\//, '') : ''}${str(f.filename)}`,
      size: num(f.filesize),
      mimetype: str(f.mimetype) || null,
      modified: isoLocal(f.timemodified),
    }));
}

// ---- course contents -------------------------------------------------------------------------

export interface ItemDate {
  label: string;
  at: string | null;
}

export interface ContentItem {
  cmid: number;
  name: string;
  type: string;
  available: boolean;
  dates: ItemDate[];
  done: boolean | null;
  description?: string;
  files?: FileInfo[];
}

export interface ContentSection {
  number: number;
  name: string;
  available: boolean;
  summary?: string;
  items: ContentItem[];
}

/** completiondata.state: 0 incomplete, 1 complete, 2 complete-pass, 3 complete-fail. */
function done(m: Raw): boolean | null {
  const cd = m.completiondata as Raw | undefined;
  if (!cd || typeof cd !== 'object') return null;
  const state = num(cd.state);
  return state === null ? null : state > 0;
}

export function projectItem(m: Raw, detail: { description: boolean; files: boolean }): ContentItem {
  const item: ContentItem = {
    cmid: Number(m.id),
    name: htmlToText(m.name) || str(m.modplural),
    type: str(m.modname),
    available: m.uservisible !== false,
    dates: arr(m.dates).map((d) => ({ label: htmlToText(d.label).replace(/:$/, ''), at: isoLocal(d.timestamp) })),
    done: done(m),
  };
  if (detail.description) {
    const text = htmlToText(m.description);
    if (text) item.description = clip(text, CAP.description);
  }
  if (detail.files && Array.isArray(m.contents)) item.files = projectFiles(m.contents);
  return item;
}

export function projectSections(raw: unknown, detail: { description: boolean; files: boolean }): ContentSection[] {
  return arr(raw).map((s) => {
    const section: ContentSection = {
      number: Number(s.section),
      name: htmlToText(s.name) || `Section ${Number(s.section)}`,
      available: s.uservisible !== false,
      items: arr(s.modules).map((m) => projectItem(m, detail)),
    };
    if (detail.description) {
      const summary = htmlToText(s.summary);
      if (summary) section.summary = clip(summary, CAP.summary);
    }
    return section;
  });
}

// ---- deadlines -------------------------------------------------------------------------------

export interface Deadline {
  name: string;
  course_id: number | null;
  course: string | null;
  type: string;
  event: string;
  due_ts: number;
  overdue: boolean;
  cmid: number | null;
  action: string | null;
}

export function projectEvent(e: Raw): Deadline {
  const course = (e.course ?? null) as Raw | null;
  // Only a module URL carries a cmid; course/view.php?id= is a course id.
  const cmidMatch = /\/mod\/[a-z0-9_]+\/view\.php\?(?:[^#]*&)?id=(\d+)/.exec(str(e.url));
  const action = (e.action ?? null) as Raw | null;
  return {
    name: htmlToText(e.activityname) || htmlToText(e.name),
    course_id: course ? num(course.id) : num(e.courseid),
    course: course ? htmlToText(course.fullname) || null : null,
    type: str(e.modulename),
    event: str(e.eventtype),
    due_ts: Number(e.timesort ?? e.timestart),
    overdue: e.overdue === true,
    cmid: cmidMatch ? Number(cmidMatch[1]) : null,
    action: action ? htmlToText(action.name) || null : null,
  };
}

// ---- assignments -----------------------------------------------------------------------------

export interface Assignment {
  id: number;
  cmid: number;
  name: string;
  course_id: number;
  course: string;
  opens: string | null;
  due: string | null;
  due_ts: number | null;
  cutoff: string | null;
  max_grade: number | null;
  team: boolean;
  intro: string;
}

export function projectAssignments(raw: unknown, introCap: number = CAP.listIntro): Assignment[] {
  const courses = arr((raw as Raw | null)?.courses);
  const out: Assignment[] = [];
  for (const c of courses) {
    for (const a of arr(c.assignments)) {
      out.push({
        id: Number(a.id),
        cmid: Number(a.cmid),
        name: htmlToText(a.name),
        course_id: Number(c.id),
        course: htmlToText(c.fullname),
        opens: isoLocal(a.allowsubmissionsfromdate),
        due: isoLocal(a.duedate),
        due_ts: pos(a.duedate),
        cutoff: isoLocal(a.cutoffdate),
        // A negative grade is a scale id, not a maximum.
        max_grade: pos(a.grade),
        team: num(a.teamsubmission) === 1,
        intro: clip(htmlToText(a.intro), introCap),
      });
    }
  }
  return out.sort((x, y) => (x.due_ts ?? Infinity) - (y.due_ts ?? Infinity) || x.name.localeCompare(y.name));
}

// ---- submission status -----------------------------------------------------------------------

export interface SubmissionStatus {
  status: string;
  team: boolean;
  /** Team assignments: the student's own status when it differs from the team's (e.g. own "submitted", team "draft"). */
  own_status: string | null;
  attempt: number | null;
  last_modified: string | null;
  locked: boolean;
  can_edit: boolean;
  can_submit: boolean;
  grading_status: string | null;
  graded: boolean;
  extension_due: string | null;
  files: FileInfo[];
  online_text: string | null;
  feedback: { grade: string | null; graded_at: string | null; comments: string | null; files: FileInfo[] } | null;
}

function pluginFiles(plugins: unknown): FileInfo[] {
  return arr(plugins).flatMap((p) => arr(p.fileareas).flatMap((fa) => projectFiles(fa.files)));
}

function pluginText(plugins: unknown, type: string, cap: number): string | null {
  const texts = arr(plugins)
    .filter((p) => str(p.type) === type)
    .flatMap((p) => arr(p.editorfields).map((f) => htmlToText(f.text)))
    .filter(Boolean);
  return texts.length ? clip(texts.join('\n\n'), cap) : null;
}

export function projectSubmissionStatus(raw: unknown): SubmissionStatus {
  const r = (raw ?? {}) as Raw;
  const last = (r.lastattempt ?? {}) as Raw;
  const team = last.teamsubmission && typeof last.teamsubmission === 'object' ? (last.teamsubmission as Raw) : null;
  const sub = team ?? (last.submission && typeof last.submission === 'object' ? (last.submission as Raw) : null);
  const fb = r.feedback && typeof r.feedback === 'object' ? (r.feedback as Raw) : null;
  const status = sub ? str(sub.status) || 'new' : 'new';
  const own = team && last.submission && typeof last.submission === 'object' ? str((last.submission as Raw).status) || 'new' : null;
  return {
    status,
    team: team !== null,
    own_status: own !== null && own !== status ? own : null,
    attempt: sub && num(sub.attemptnumber) !== null ? Number(sub.attemptnumber) + 1 : null,
    last_modified: sub && status !== 'new' ? isoLocal(sub.timemodified) : null,
    locked: last.locked === true,
    can_edit: last.canedit === true,
    can_submit: last.cansubmit === true,
    grading_status: str(last.gradingstatus) || null,
    graded: last.graded === true,
    extension_due: isoLocal(last.extensionduedate),
    files: sub ? pluginFiles(sub.plugins) : [],
    online_text: sub ? pluginText(sub.plugins, 'onlinetext', CAP.onlineText) : null,
    feedback: fb
      ? {
          grade: htmlToText(fb.gradefordisplay) || null,
          graded_at: isoLocal(fb.gradeddate),
          comments: pluginText(fb.plugins, 'comments', CAP.feedback),
          files: pluginFiles(fb.plugins),
        }
      : null,
  };
}

// ---- grades ----------------------------------------------------------------------------------

export interface GradeItem {
  name: string;
  type: string;
  module: string | null;
  cmid: number | null;
  grade: string | null;
  range: string | null;
  percentage: string | null;
  weight: string | null;
  feedback: string | null;
  graded_at: string | null;
  hidden: boolean;
}

const dash = (v: unknown): string | null => {
  const s = htmlToText(v);
  return s && s !== '-' ? s : null;
};

export function projectGradeItems(raw: unknown): GradeItem[] {
  const ug = arr((raw as Raw | null)?.usergrades)[0];
  if (!ug) return [];
  return arr(ug.gradeitems).map((g) => {
    const type = str(g.itemtype);
    const name = htmlToText(g.itemname) || (type === 'course' ? 'Course total' : type === 'category' ? 'Category total' : 'Grade item');
    const feedback = htmlToText(g.feedback);
    return {
      name,
      type,
      module: str(g.itemmodule) || null,
      cmid: pos(g.cmid),
      grade: dash(g.gradeformatted),
      range: dash(g.rangeformatted),
      percentage: dash(g.percentageformatted),
      weight: dash(g.weightformatted),
      feedback: feedback ? clip(feedback, CAP.feedback) : null,
      graded_at: isoLocal(g.gradedategraded),
      hidden: g.gradeishidden === true,
    };
  });
}

export interface CourseGrade {
  course_id: number;
  grade: string | null;
}

export function projectOverviewGrades(raw: unknown): CourseGrade[] {
  return arr((raw as Raw | null)?.grades).map((g) => ({ course_id: Number(g.courseid), grade: dash(g.grade) }));
}

// ---- module detail (get_course_item) ---------------------------------------------------------

/** Per-module "by courses" functions: list key in the response, and the field holding the cmid. */
export const MODULE_DETAIL: Record<string, { fn: string; list: string | null; cmidField: string }> = {
  quiz: { fn: 'mod_quiz_get_quizzes_by_courses', list: 'quizzes', cmidField: 'coursemodule' },
  page: { fn: 'mod_page_get_pages_by_courses', list: 'pages', cmidField: 'coursemodule' },
  resource: { fn: 'mod_resource_get_resources_by_courses', list: 'resources', cmidField: 'coursemodule' },
  folder: { fn: 'mod_folder_get_folders_by_courses', list: 'folders', cmidField: 'coursemodule' },
  url: { fn: 'mod_url_get_urls_by_courses', list: 'urls', cmidField: 'coursemodule' },
  label: { fn: 'mod_label_get_labels_by_courses', list: 'labels', cmidField: 'coursemodule' },
  book: { fn: 'mod_book_get_books_by_courses', list: 'books', cmidField: 'coursemodule' },
  // mod_forum_get_forums_by_courses returns a bare array keyed by cmid.
  forum: { fn: 'mod_forum_get_forums_by_courses', list: null, cmidField: 'cmid' },
};

export function findModuleRecord(raw: unknown, modname: string, cmid: number): Raw | null {
  const spec = MODULE_DETAIL[modname];
  if (!spec) return null;
  const list = spec.list === null ? arr(raw) : arr((raw as Raw | null)?.[spec.list]);
  return list.find((x) => Number(x[spec.cmidField]) === cmid) ?? null;
}

export interface QuizDetail {
  opens: string | null;
  closes: string | null;
  time_limit_minutes: number | null;
  attempts_allowed: number | null;
  max_grade: number | null;
}

export function projectQuiz(q: Raw): QuizDetail {
  const limit = pos(q.timelimit);
  const attempts = num(q.attempts);
  return {
    opens: isoLocal(q.timeopen),
    closes: isoLocal(q.timeclose),
    time_limit_minutes: limit === null ? null : Math.round(limit / 60),
    // 0 = unlimited.
    attempts_allowed: attempts === null || attempts === 0 ? null : attempts,
    max_grade: pos(q.grade),
  };
}
