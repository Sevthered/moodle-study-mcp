/**
 * The five D18 scenarios. Each picks its target from the generated dataset, builds the student's
 * prompt, and checks the run against facts known from the dataset (the quality guard: any failed
 * check means the run's answer is not good enough, whatever it cost).
 */
import fs from 'node:fs';
import path from 'node:path';
import { DAY, type Dataset } from './generate.ts';

type Raw = Record<string, unknown>;

export interface RunTrace {
  answer: string;
  tools: Array<{ name: string; input: Raw; result: string; isError: boolean }>;
  downloadDir: string;
}

export interface Check {
  name: string;
  ok: boolean;
  detail?: string;
}

export interface Scenario {
  id: string;
  title: string;
  prompt: string;
  check(t: RunTrace): Check[];
}

const modulesOf = (ds: Dataset) =>
  ds.courses.flatMap((c) => c.sections.flatMap((s) => (s.modules as Raw[]).map((m) => ({ course: c, section: s, m }))));
const filesOf = (m: Raw) => (m.contents as Raw[]).filter((f) => f.type === 'file');
const norm = (s: string) => s.normalize('NFC').toLowerCase().replace(/\s+/g, ' ');
const has = (answer: string, needle: string) => norm(answer).includes(norm(needle));
/** The distinctive start of a generated activity name ("Assignment 3.2: limits"). */
const label = (name: string) => name.split(':')[0] ?? name;
const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];

/** A date counts as stated if the ISO form, or the month name with the day number, is in the answer. */
function statesDate(answer: string, ts: number): boolean {
  const d = new Date(ts * 1000);
  const iso = d.toISOString().slice(0, 10);
  const month = MONTHS[d.getUTCMonth()]!;
  const a = norm(answer);
  const day = d.getUTCDate();
  const nearDay = [day - 1, day, day + 1]; // the student's time zone can move a late deadline by a day
  return a.includes(iso) || ((a.includes(month) || a.includes(month.slice(0, 3))) && nearDay.some((n) => new RegExp(`\\b${n}\\b`).test(a)));
}

function walk(dir: string): string[] {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(dir, e.name)) : e.name.startsWith('.') ? [] : [e.name]));
}

export function scenarios(ds: Dataset): Scenario[] {
  const now = ds.now;
  const course = (id: unknown) => ds.courses.find((c) => c.id === id)!;

  // 1 — due this week
  const week = ds.events.filter((e) => (e.timesort as number) >= now && (e.timesort as number) <= now + 7 * DAY);
  const s1: Scenario = {
    id: 'due-week',
    title: 'What is due in the next 7 days',
    prompt: 'What do I have due in the next 7 days on Moodle? List each item with its course and deadline.',
    check: (t) => week.map((e) => ({ name: `lists ${label(String(e.activityname))}`, ok: has(t.answer, label(String(e.activityname))) })),
  };

  // 2 — prepare one assignment: the next one due that has a brief attached
  const upcoming = ds.courses.flatMap((c) => c.assignments.map((a) => ({ c, a }))).filter(({ a }) => (a.duedate as number) > now).sort((x, y) => (x.a.duedate as number) - (y.a.duedate as number));
  const target = upcoming.find(({ a }) => (a.introattachments as Raw[]).length > 0) ?? upcoming[0]!;
  const brief = (target.a.introattachments as Raw[]).map((f) => String(f.filename));
  const pagesLimit = ds.handIn.get(target.a.id as number)!;
  const s2: Scenario = {
    id: 'prepare-assignment',
    title: 'Prepare one assignment (brief + attached files)',
    prompt: `I need to start on "${label(String(target.a.name))}" in ${target.c.fullname}. Read what is asked, including any attached files, and tell me what I have to hand in and by when.`,
    check: (t) => [
      { name: 'states the deadline', ok: statesDate(t.answer, target.a.duedate as number) },
      { name: `states the hand-in (one PDF, at most ${pagesLimit} pages)`, ok: new RegExp(`\\b${pagesLimit}\\s*(?:-\\s*)?pages?\\b`, 'i').test(t.answer) && /pdf/i.test(t.answer) },
      ...brief.map((f) => ({ name: `read attachment ${f}`, ok: t.tools.some((x) => x.name.endsWith('read_file') && String(x.input.file) === f && !x.isError) })),
    ],
  };

  // 3 — grades overview
  const totals = ds.courses.filter((c) => c.total.raw !== null);
  const s3: Scenario = {
    id: 'grades',
    title: 'Grades overview',
    prompt: 'How am I doing this term? Give me my current grade in each course.',
    check: (t) =>
      totals.map((c) => {
        const g = c.total.raw!.toFixed(2);
        return { name: `grade ${c.shortname}`, ok: has(t.answer, g) || has(t.answer, g.replace('.', ',')) };
      }),
  };

  // 4 — download every PDF of one topic: the accessible section with the most PDFs, 4–15 of them
  const sections = ds.courses
    .filter((c) => c.accessible)
    .flatMap((c) => c.sections.map((s) => ({ c, s, pdfs: (s.modules as Raw[]).filter((m) => m.uservisible !== false).flatMap((m) => filesOf(m).filter((f) => f.mimetype === 'application/pdf').map((f) => String(f.filename))) })))
    .filter((x) => x.pdfs.length >= 4 && x.pdfs.length <= 15)
    .sort((a, b) => b.pdfs.length - a.pdfs.length);
  const topic = sections[0]!;
  const s4: Scenario = {
    id: 'download-topic',
    title: 'Download every PDF of one topic',
    prompt: `Download all the PDF files from the section "${String(topic.s.name)}" of ${topic.c.fullname} to my computer.`,
    check: (t) => {
      const saved = new Set(walk(t.downloadDir));
      return [...new Set(topic.pdfs)].map((f) => ({ name: `saved ${f}`, ok: saved.has(f) }));
    },
  };

  // 5 — study one long PDF in parts: the largest PDF in a visible activity
  const big = modulesOf(ds)
    .filter(({ course: c, m }) => c.accessible && m.uservisible !== false)
    .flatMap(({ course: c, m }) => filesOf(m).filter((f) => f.mimetype === 'application/pdf').map((f) => ({ c, m, f })))
    .sort((a, b) => (b.f.filesize as number) - (a.f.filesize as number))[0]!;
  const s5: Scenario = {
    id: 'study-pdf',
    title: 'Study one long PDF in parts',
    prompt: `I have to study "${String(big.f.filename)}" from ${course(big.c.id).fullname}. Read the whole document and give me a structured summary, part by part.`,
    check: (t) => {
      const reads = t.tools.filter((x) => x.name.endsWith('read_file') && String(x.input.file) === big.f.filename && !x.isError).map((x) => x.result);
      return [
        { name: 'read the start', ok: reads.some((r) => /\bPage 1\b/.test(r)) },
        { name: 'read to the end', ok: reads.some((r) => /end of file/.test(r)) },
      ];
    },
  };

  return [s1, s2, s3, s4, s5];
}
