/**
 * A fully synthetic site shape for the benchmark: invented counts, sizes and dates from fixed
 * parameters and a seed, derived from no real site. `bench/shape-default.json` is this output.
 *   node bench/make-shape.ts > bench/shape-default.json
 * To benchmark against your own site's size, use `moodle-study-mcp smoke --shape` and keep that
 * file private (it describes one student's courses and term).
 */
import type { CourseShape, FileShape, ModuleShape, SiteShape } from '../src/shape.ts';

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
const rand = rng(20261130);
const int = (lo: number, hi: number) => lo + Math.floor(rand() * (hi - lo + 1));
const pick = <T>(weights: Array<[T, number]>): T => {
  let r = rand() * weights.reduce((s, [, w]) => s + w, 0);
  for (const [v, w] of weights) if ((r -= w) < 0) return v;
  return weights[0]![0];
};
const kb = (n: number) => Math.round(n) * 1024;
/** Lecture-file sizes: mostly a few hundred KB, some a few MB. */
const size = () => kb(Math.min(8000, Math.exp(5.5 + rand() * 2.6)));

const TYPES: Array<[string, number]> = [
  ['resource', 27], ['url', 16], ['folder', 13], ['quiz', 10], ['assign', 9], ['label', 8], ['h5pactivity', 4], ['forum', 3], ['scorm', 3], ['page', 2], ['lti', 1],
];
const DOCS: Array<[string, number]> = [
  ['application/pdf', 85],
  ['application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 5],
  ['application/vnd.openxmlformats-officedocument.wordprocessingml.document', 4],
  ['application/zip', 3],
  ['text/plain', 3],
];

function filesFor(mod: string): FileShape[] {
  if (mod === 'resource') return [{ type: 'file', bytes: size(), mime: pick(DOCS) }];
  if (mod === 'folder') return Array.from({ length: int(2, 9) }, () => ({ type: 'file', bytes: size(), mime: pick(DOCS) }));
  if (mod === 'url') return [{ type: 'url', bytes: 0, mime: null }];
  return [];
}

function module(mod: string): ModuleShape {
  return {
    mod,
    name_len: int(12, 60),
    description_len: rand() < 0.25 ? int(80, 1500) : 0,
    visible: rand() > 0.03,
    restricted: rand() < 0.05,
    dates: mod === 'assign' || mod === 'quiz' ? 2 : 0,
    files: filesFor(mod),
    detail_len: ['resource', 'folder', 'url', 'quiz', 'forum', 'label', 'page'].includes(mod) ? (mod === 'page' ? int(2000, 9000) : int(0, 800)) : null,
  };
}

const courses: CourseShape[] = [];
for (let c = 0; c < 8; c++) {
  const sections = Array.from({ length: int(4, 15) }, (_, s) => ({
    name_len: s === 0 ? 7 : int(10, 50),
    summary_len: rand() < 0.4 ? int(50, 2500) : 0,
    modules: Array.from({ length: s === 0 ? int(1, 3) : int(1, 7) }, () => module(pick(TYPES))),
  }));
  courses.push({ fullname_len: int(20, 60), summary_len: rand() < 0.2 ? int(40, 400) : 0, accessible: true, sections, assignments: [], grade_items: int(0, 20) });
}

// Fixed points every scenario needs, so the benchmark does not depend on the dice:
// a topic with eight PDFs to download, and one long PDF to study.
courses[1]!.sections[2]!.modules.push({ ...module('folder'), files: Array.from({ length: 8 }, () => ({ type: 'file', bytes: size(), mime: 'application/pdf' })) });
courses[0]!.sections[1]!.modules.unshift({ ...module('resource'), files: [{ type: 'file', bytes: kb(3200), mime: 'application/pdf' }] });

// Assignments: one per assign module, due over the term; briefs attached to about half.
const offsets: number[] = [];
for (const c of courses) {
  for (const s of c.sections) {
    for (const m of s.modules.filter((x) => x.mod === 'assign')) {
      const due = int(-60, 40);
      offsets.push(due);
      c.assignments.push({ intro_len: int(300, 2000), intro_files: rand() < 0.5 ? 1 : 0, due_in_days: due });
      void m;
    }
  }
}
// Calendar action events: every upcoming deadline, two overdue unsubmitted ones, two quizzes closing.
const overdue = offsets.filter((d) => d < -3 && d > -30).slice(0, 2);
const events = [
  ...offsets.filter((d) => d > 0).map((d) => ({ in_days: d, mod: 'assign' })),
  ...overdue.map((d) => ({ in_days: d, mod: 'assign' })),
  { in_days: 9, mod: 'quiz' },
  { in_days: 23, mod: 'quiz' },
].sort((a, b) => a.in_days - b.in_days);

const shape: SiteShape = { shape: 1, moodle_major: '4.5', courses, events, overview_grades: courses.filter((c) => c.grade_items > 0).length };
process.stdout.write(`${JSON.stringify(shape)}\n`);
