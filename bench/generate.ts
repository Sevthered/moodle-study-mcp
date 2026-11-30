/**
 * Shape (src/shape.ts, from `smoke --shape`) → a synthetic Moodle site of the same size, for the
 * token and speed benchmark (D18). Deterministic for a given shape, seed and `now`. All names and
 * text are invented. Assumed, not measured: PDF page count (~1 page per 50 KB, 1–60 pages) and
 * ~1500 characters of text per page; submission and grading state; which events belong to which
 * activity.
 */
import { makePdf, prose } from '../test/fixtures/make-pdf.ts';
import { makeDocx, makeXlsx, makeZip } from '../test/fixtures/make-office.ts';
import type { CourseShape, ModuleShape, SiteShape } from '../src/shape.ts';

export const DAY = 86_400;
export const USER_ID = 4242;
/** The test fixtures' fake token (allowed by the staged-secret scan); never a real one. */
export const TOKEN = '0123456789abcdef0123456789abcdef';

type Raw = Record<string, unknown>;

export interface BenchFile {
  bytes: Buffer;
  mimetype: string;
}

export interface BenchCourse {
  id: number;
  shortname: string;
  fullname: string;
  summary: string;
  accessible: boolean;
  sections: Raw[];
  assignments: Raw[];
  gradeItems: Raw[];
  total: { grade: string; raw: number | null };
}

export interface Dataset {
  now: number;
  courses: BenchCourse[];
  /** cmid → course_module record (core_course_get_course_module). */
  cms: Map<number, Raw>;
  /** Module-detail records by Moodle function (mod_X_get_Xs_by_courses). */
  detail: Map<string, Raw[]>;
  /** assignid → mod_assign_get_submission_status answer. */
  submissions: Map<number, Raw>;
  events: Raw[];
  /** pluginfile path (after webservice/pluginfile.php/) → bytes. */
  files: Map<string, BenchFile>;
  /** assignid → the page limit its instructions set for the hand-in (a fact the answer must state). */
  handIn: Map<number, number>;
}

const SUBJECTS = [
  'Linear Algebra', 'Calculus I', 'Physics for Engineers', 'Programming Fundamentals', 'Statistics', 'Computer Networks',
  'Databases', 'Discrete Mathematics', 'Technical English', 'Electronics', 'Operating Systems', 'Ethics and Technology',
];
const TOPICS = ['vectors', 'matrices', 'limits', 'derivatives', 'integrals', 'recursion', 'sorting', 'graphs', 'probability', 'circuits', 'protocols', 'queries', 'processes', 'memory', 'waves', 'energy'];
const MIME_EXT: Record<string, string> = {
  'application/pdf': 'pdf',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': 'xlsx',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'docx',
  'application/zip': 'zip',
  'text/plain': 'txt',
  'application/msword': 'doc',
  'image/png': 'png',
  'image/jpeg': 'jpg',
};

/** mulberry32: small seeded PRNG so a dataset is reproducible. */
function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Invented text of about `n` characters (HTML when `html`). */
function text(seed: string, n: number, html = true): string {
  if (n <= 0) return '';
  const body = prose(seed, n).join(' ').slice(0, Math.max(1, n - (html ? 7 : 0)));
  return html ? `<p>${body}</p>` : body;
}

/** A name of about `len` characters built from `base`. */
function fit(base: string, len: number, seed: string): string {
  if (base.length >= len) return base.slice(0, Math.max(len, 4)).trimEnd();
  return `${base} ${prose(seed, len).join(' ')}`.slice(0, len).trimEnd();
}

const MOD_LABEL: Record<string, string> = {
  resource: 'Slides', url: 'Link', folder: 'Materials', quiz: 'Quiz', assign: 'Assignment', label: 'Note', h5pactivity: 'Interactive exercise',
  scorm: 'Self-study unit', forum: 'Forum', customcert: 'Certificate', kalvidres: 'Video', page: 'Page', subsection: 'Subsection', book: 'Handbook',
};

function pdf(seed: string, listedBytes: number): Buffer {
  const pages = Math.min(60, Math.max(1, Math.round(listedBytes / 50_000)));
  return makePdf(Array.from({ length: pages }, (_, p) => ({ lines: [`Page ${p + 1}`, ...prose(`${seed}p${p}`, 1500)] })));
}

function fileFor(seed: string, mime: string | null, listedBytes: number): BenchFile {
  const m = mime ?? 'application/octet-stream';
  if (m === 'application/pdf') return { bytes: pdf(seed, listedBytes), mimetype: m };
  if (m.endsWith('spreadsheetml.sheet')) return { bytes: makeXlsx(), mimetype: m };
  if (m.endsWith('wordprocessingml.document')) return { bytes: makeDocx({ filler: 40 }), mimetype: m };
  if (m === 'application/zip') return { bytes: makeZip(), mimetype: m };
  if (m === 'text/plain') return { bytes: Buffer.from(prose(seed, Math.min(20_000, Math.max(200, listedBytes))).join('\n')), mimetype: m };
  return { bytes: Buffer.alloc(Math.min(listedBytes || 1024, 256_000), 0x2a), mimetype: m };
}

export function generate(shape: SiteShape, opts: { now?: number; seed?: number; wwwroot: string }): Dataset {
  const now = opts.now ?? Math.floor(Date.now() / 1000);
  const rand = rng(opts.seed ?? 1);
  const pf = (path: string) => `${opts.wwwroot}/webservice/pluginfile.php/${path}`;
  const ds: Dataset = { now, courses: [], cms: new Map(), detail: new Map(), submissions: new Map(), events: [], files: new Map(), handIn: new Map() };
  const addDetail = (fn: string, rec: Raw) => ds.detail.set(fn, [...(ds.detail.get(fn) ?? []), rec]);
  let cmid = 50_000;
  let ctx = 1_000;
  let assignId = 9_000;
  // Calendar action events exist only for work still to do: future deadlines and overdue unsubmitted
  // work. The shape's event offsets say which assignments are overdue and when quizzes close.
  const overdueAssign = shape.events.filter((e) => e.mod === 'assign' && e.in_days < 0).map((e) => e.in_days);
  const quizCloses = shape.events.filter((e) => e.mod === 'quiz').map((e) => e.in_days);

  shape.courses.forEach((cs: CourseShape, ci) => {
    const id = 2_001 + ci;
    const subject = SUBJECTS[ci % SUBJECTS.length]!;
    const shortname = `${subject.replace(/[^A-Z]/g, '') || 'C'}-${ci + 1}`;
    const assignShapes = [...cs.assignments];
    const course: BenchCourse = {
      id, shortname, fullname: fit(subject, Math.max(cs.fullname_len, subject.length), `c${ci}`), summary: text(`cs${ci}`, cs.summary_len),
      accessible: cs.accessible, sections: [], assignments: [], gradeItems: [], total: { grade: '-', raw: null },
    };
    const graded: Array<{ cmid: number; name: string; mod: string; grade: number | null }> = [];

    cs.sections.forEach((ss, si) => {
      const topic = TOPICS[(ci * 3 + si) % TOPICS.length]!;
      const modules = ss.modules.map((ms: ModuleShape, mi) => {
        const cm = ++cmid;
        // An assign activity's instance is its assignment id, as in Moodle.
        const instance = ms.mod === 'assign' ? ++assignId : ++ctx;
        const label = MOD_LABEL[ms.mod] ?? 'Activity';
        const name = fit(`${label} ${si}.${mi + 1}: ${topic}`, ms.name_len, `n${cm}`);
        ds.cms.set(cm, { id: cm, course: id, modname: ms.mod, instance, name, section: si + 1, sectionnum: si, groupmode: 0, completion: 1 });
        const contents = ms.files.map((f, fi) => {
          if (f.type === 'url') return { type: 'url', filename: name, filepath: null, filesize: 0, fileurl: `https://example.edu/${topic}/${cm}`, timemodified: now - 30 * DAY, mimetype: null };
          const ext = (f.mime && MIME_EXT[f.mime]) ?? 'bin';
          const filename = `${topic}-${si}-${mi + 1}${fi ? `-${fi}` : ''}.${ext}`;
          const path = `${instance}/mod_${ms.mod}/content/0/${filename}`;
          const file = fileFor(`f${cm}-${fi}`, f.mime, f.bytes);
          ds.files.set(path, file);
          return {
            type: 'file', filename, filepath: '/', filesize: file.bytes.length, fileurl: pf(`${path}?forcedownload=1`), timemodified: now - (20 + si) * DAY,
            mimetype: file.mimetype, isexternalfile: false, author: 'Course teacher', license: 'allrightsreserved',
          };
        });
        const mod: Raw = {
          id: cm, name, instance, modname: ms.mod, modplural: `${label}s`, uservisible: ms.visible, visible: 1, visibleoncoursepage: 1,
          url: `${opts.wwwroot}/mod/${ms.mod}/view.php?id=${cm}`, description: ms.description_len ? text(`d${cm}`, ms.description_len) : undefined,
          availabilityinfo: ms.restricted ? '<p>Not available unless: the previous activity is complete</p>' : undefined,
          dates: [], contents, contentsinfo: contents.length ? { filescount: contents.length, lastmodified: now - 20 * DAY } : undefined,
        };

        // Module-detail record: intro (+ page content) of about detail_len characters.
        const intro = text(`i${cm}`, ms.detail_len ?? 0);
        const fn = { page: 'mod_page_get_pages_by_courses', resource: 'mod_resource_get_resources_by_courses', folder: 'mod_folder_get_folders_by_courses',
          url: 'mod_url_get_urls_by_courses', label: 'mod_label_get_labels_by_courses', book: 'mod_book_get_books_by_courses',
          quiz: 'mod_quiz_get_quizzes_by_courses', forum: 'mod_forum_get_forums_by_courses' }[ms.mod];
        if (fn) {
          const rec: Raw = { [ms.mod === 'forum' ? 'cmid' : 'coursemodule']: cm, course: id, name, intro, introfiles: [] };
          if (ms.mod === 'url') rec.externalurl = `https://example.edu/${topic}/${cm}`;
          if (ms.mod === 'quiz') {
            const upcoming = quizCloses.shift();
            const closes = now + (upcoming ?? -Math.round(10 + rand() * 80)) * DAY;
            Object.assign(rec, { timeopen: closes - 7 * DAY, timeclose: closes, timelimit: 1800, attempts: 2, grade: 10 });
            mod.dates = [{ label: 'Opens:', timestamp: closes - 7 * DAY }, { label: 'Closes:', timestamp: closes }];
            const done = closes < now;
            graded.push({ cmid: cm, name, mod: 'quiz', grade: done ? Math.round(rand() * 100) / 10 : null });
            if (!done) {
              ds.events.push(eventFor(opts.wwwroot, { id: cm, cmid: cm, course, name, mod: 'quiz', type: 'close', at: closes, now }));
            }
          }
          addDetail(fn, rec);
        }

        if (ms.mod === 'assign') {
          const a = assignShapes.shift() ?? { intro_len: 400, intro_files: 0, due_in_days: 14 };
          const aid = instance;
          const due = a.due_in_days === null ? 0 : now + a.due_in_days * DAY + 23 * 3600 - (now % DAY);
          // Real instructions say what to hand in; word salad sent the model hunting for them elsewhere.
          const pagesLimit = 2 + (aid % 7);
          ds.handIn.set(aid, pagesLimit);
          const task = `Task: solve the ${topic} problems${a.intro_files ? ' in the attached brief' : ' below'}.`;
          const deliver = `Hand in: one PDF with your worked solutions, at most ${pagesLimit} pages.`;
          const attachments = Array.from({ length: a.intro_files }, (_, k) => {
            const filename = `brief-${aid}${k ? `-${k}` : ''}.pdf`;
            const path = `${instance}/mod_assign/introattachment/0/${filename}`;
            const problems = Array.from({ length: 5 }, (_, q) => `Problem ${q + 1}. ${prose(`q${aid}-${q}`, 300).join(' ')}`);
            const file = { bytes: makePdf([{ lines: [`Assignment brief: ${name}`, task, deliver, '', ...problems] }, { lines: prose(`a${aid}-${k}`, 1500) }]), mimetype: 'application/pdf' };
            ds.files.set(path, file);
            return { filename, filepath: '/', filesize: file.bytes.length, fileurl: pf(path), mimetype: 'application/pdf', timemodified: now - 25 * DAY };
          });
          course.assignments.push({
            id: aid, cmid: cm, course: id, name, duedate: due, allowsubmissionsfromdate: due ? due - 21 * DAY : 0, cutoffdate: 0, grade: 10, teamsubmission: 0,
            intro: `<p>${task}</p><p>${deliver}</p>${text(`ai${aid}`, Math.max(0, a.intro_len - task.length - deliver.length - 14))}`, introattachments: attachments, introfiles: [],
          });
          if (due) mod.dates = [{ label: 'Due:', timestamp: due }];
          const past = due !== 0 && due < now;
          const k = past ? overdueAssign.indexOf(a.due_in_days!) : -1;
          if (k >= 0) overdueAssign.splice(k, 1);
          const submitted = past && k < 0;
          const grade = submitted && rand() < 0.7 ? Math.round((5 + rand() * 5) * 10) / 10 : null;
          ds.submissions.set(aid, submission(opts.wwwroot, instance, aid, submitted, grade, now));
          graded.push({ cmid: cm, name, mod: 'assign', grade });
          if (due && !submitted) {
            ds.events.push(eventFor(opts.wwwroot, { id: cm, cmid: cm, course, name, mod: 'assign', type: 'due', at: due, now }));
          }
        }
        return mod;
      });
      course.sections.push({
        id: 3_000 + ci * 100 + si, name: fit(si === 0 ? 'General' : `Topic ${si}: ${topic}`, ss.name_len || 7, `s${ci}-${si}`), visible: 1,
        summary: text(`ss${ci}-${si}`, ss.summary_len), summaryformat: 1, section: si, hiddenbynumsections: 0, uservisible: true, modules,
      });
    });

    // Grade items: activity items first (assign, quiz), manual items to reach the shape's count, then the course total.
    const items: Raw[] = [];
    const want = Math.max(0, cs.grade_items - 1);
    for (const g of graded.slice(0, want)) items.push(gradeItem(items.length + 1, g.name, 'mod', g.mod, g.cmid, g.grade));
    while (items.length < want) items.push(gradeItem(items.length + 1, `Participation ${items.length + 1}`, 'manual', null, null, rand() < 0.5 ? Math.round(rand() * 100) / 10 : null));
    const marks = items.map((i) => i._grade as number | null).filter((g): g is number => g !== null);
    const total = marks.length ? Math.round((marks.reduce((s, g) => s + g, 0) / marks.length) * 100) / 100 : null;
    if (cs.grade_items > 0) items.push(gradeItem(items.length + 1, null, 'course', null, null, total));
    course.gradeItems = items.map(({ _grade, ...rest }) => rest);
    course.total = { grade: total === null ? '-' : total.toFixed(2).replace('.', ','), raw: total };
    ds.courses.push(course);
  });

  ds.events.sort((a, b) => (a.timesort as number) - (b.timesort as number));
  return ds;
}

function gradeItem(id: number, itemname: string | null, itemtype: string, itemmodule: string | null, cmid: number | null, grade: number | null): Raw {
  const fmt = grade === null ? '-' : grade.toFixed(2).replace('.', ',');
  return {
    id, itemname, itemtype, itemmodule, cmid, gradeformatted: fmt, rangeformatted: '0,00&ndash;10,00', percentageformatted: grade === null ? '-' : `${(grade * 10).toFixed(2).replace('.', ',')} %`,
    weightformatted: '-', feedback: grade !== null && itemtype === 'mod' ? '<p>Well done; review the second part.</p>' : '', gradeishidden: false, _grade: grade,
  };
}

function submission(wwwroot: string, instance: number, aid: number, past: boolean, grade: number | null, now: number): Raw {
  const pf = (path: string) => `${wwwroot}/webservice/pluginfile.php/${path}`;
  const files = past
    ? [{ area: 'submission_files', files: [{ filename: `submission-${aid}.pdf`, filepath: '/', filesize: 1000, mimetype: 'application/pdf', timemodified: now - 2 * DAY, fileurl: pf(`${instance}/assignsubmission_file/submission_files/${aid}/submission-${aid}.pdf`) }] }]
    : [];
  return {
    lastattempt: {
      submission: { id: aid, userid: USER_ID, attemptnumber: 0, status: past ? 'submitted' : 'new', timemodified: now - 2 * DAY, plugins: [{ type: 'file', name: 'File submissions', fileareas: files }] },
      submissiongroupmemberswhoneedtosubmit: [], locked: false, graded: grade !== null, canedit: !past, cansubmit: !past, gradingstatus: grade !== null ? 'released' : 'notgraded', usergroups: [],
    },
    ...(grade !== null
      ? { feedback: { grade: { id: aid, assignment: aid, userid: USER_ID, grade: grade.toFixed(5) }, gradefordisplay: `${grade.toFixed(2).replace('.', ',')}&nbsp;/&nbsp;10,00`, gradeddate: now - DAY, plugins: [{ type: 'comments', name: 'Feedback comments', editorfields: [{ name: 'comments', text: '<p>Clear work; check the units in part 2.</p>', format: 1 }] }] } }
      : {}),
    warnings: [],
  };
}

function eventFor(wwwroot: string, o: { id: number; cmid: number; course: BenchCourse; name: string; mod: string; type: string; at: number; now: number }): Raw {
  return {
    id: o.id, name: `${o.name} ${o.type === 'due' ? 'is due' : 'closes'}`, activityname: o.name, modulename: o.mod, eventtype: o.type, timestart: o.at, timesort: o.at,
    overdue: o.at < o.now, description: '', userid: USER_ID, instance: o.cmid,
    course: { id: o.course.id, fullname: o.course.fullname, shortname: o.course.shortname, summary: o.course.summary, viewurl: `${wwwroot}/course/view.php?id=${o.course.id}` },
    action: { name: o.mod === 'assign' ? 'Add submission' : 'Attempt quiz now', url: `${wwwroot}/mod/${o.mod}/view.php?id=${o.cmid}`, itemcount: 1, actionable: true },
    url: `${wwwroot}/mod/${o.mod}/view.php?id=${o.cmid}`,
  };
}
