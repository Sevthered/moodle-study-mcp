import type { McpServer } from '@modelcontextprotocol/server';
import * as z from 'zod';
import type { Service } from '../service.js';
import { OVERDUE_DAYS } from '../service.js';
import type { ContentItem, FileInfo, SubmissionStatus } from '../study/project.js';
import { isoLocal, relative } from '../text.js';
import { DATA_NOTE, READ, guarded, lean, refreshArg, result, siteArg } from './common.js';

const id = (what: string) => z.number().int().positive().describe(what);
/** A course id or part of its name (D20): the service resolves it, so no list_courses call is needed first. */
const course = (what: string) => z.union([z.number().int().positive(), z.string().trim().min(2).max(100)]).describe(`${what} A name of digits only is read as an id.`);

// ---- text rendering --------------------------------------------------------------------------

const size = (n: number | null) => (n === null ? '' : n >= 1_048_576 ? ` ${(n / 1_048_576).toFixed(1)} MB` : ` ${Math.max(1, Math.round(n / 1024))} KB`);
const fileLines = (files: FileInfo[], indent: string) =>
  files.map((f) => `${indent}- file: ${f.name}${size(f.size)}${f.mimetype ? ` (${f.mimetype})` : ''}${f.modified ? `, updated ${f.modified.slice(0, 10)}` : ''}`);
const DOWNLOAD_HINT = 'To read a file\'s text: read_file; to save a file to the student\'s computer: download_file — both with this cmid, the file name as listed and its area.';
const when = (ts: number | null, now: number) => (ts ? `due ${isoLocal(ts)} (${relative(ts, now)})` : 'no due date');

function itemLine(i: ContentItem): string {
  const bits = [`[cmid ${i.cmid}] ${i.type}: ${i.name}`];
  for (const d of i.dates) if (d.at) bits.push(`${d.label} ${d.at}`);
  // Completion: null means Moodle does not track it for this item.
  if (i.done !== null) bits.push(i.done ? 'done' : 'not done');
  if (!i.available) bits.push('not available yet');
  return `- ${bits.join(' — ')}`;
}

/**
 * What the student can still do, in Moodle's terms. cansubmit is the "Submit assignment" button
 * (mod/assign/locallib.php show_submit_button, MOODLE_405_STABLE): false when the work is already
 * submitted, when nothing has been added yet, or when the assignment has no draft step (then adding
 * work is handing it in). A bare "can submit: no" reads as "you cannot hand it in", which is wrong.
 */
export function submitLine(s: SubmissionStatus): string {
  const edit = `Can add or change the submission: ${s.can_edit ? 'yes' : 'no'}${s.locked ? ' (locked by the teacher)' : ''}.`;
  if (s.can_submit) return `${edit} It is a draft: it is handed in only after the "Submit assignment" step.`;
  if (s.status === 'submitted') return `${edit} It has been submitted for grading.`;
  if (s.own_status === 'submitted') return `${edit} The student has submitted; the group submission waits for other members.`;
  if (!s.files.length && !s.online_text) {
    if (!s.can_edit) return `${edit} Nothing has been handed in, and submissions are not open to this student now (not open yet, past the cut-off date, or locked).`;
    return `${edit} Nothing has been added yet. After adding work, the status shows whether it already counts as handed in, or needs the "Submit assignment" step.`;
  }
  return `${edit} This assignment has no separate "Submit assignment" step${s.status === 'draft' ? ' available now' : ''}.`;
}

function indentBlock(text: string, indent: string): string {
  return text
    .split('\n')
    .map((l) => indent + l)
    .join('\n');
}

export function registerStudyTools(server: McpServer, service: Service): void {
  // ---- get_course_contents ---------------------------------------------------------------------
  server.registerTool(
    'get_course_contents',
    {
      title: 'Course contents',
      description:
        'One course. Without section: an outline of every section and its activities (cmid, type, name, dates, done or not). ' +
        'With section: that section in full, with descriptions. include_files adds the files of resources and folders.',
      inputSchema: lean(z.object({
        site: siteArg,
        course: course('Course id, or part of its name (2+ characters).'),
        section: z.number().int().min(0).max(1000).optional().describe('Section number from the outline (0 = general).'),
        include_files: z.boolean().default(false),
        refresh: refreshArg,
      })),
      annotations: READ,
    },
    async (args) =>
      guarded('get_course_contents', args, async () => {
        const r = await service.courseContents(args.site, await service.resolveCourse(args.site, args.course, args.refresh), { section: args.section, includeFiles: args.include_files, refresh: args.refresh });
        const items = r.sections.reduce((n, s) => n + s.items.length, 0);
        const head =
          args.section === undefined
            ? `Outline of ${r.course ?? 'course'} [${r.courseId}] on ${r.site.alias} — ${r.sections.length} section(s), ${items} item(s).`
            : `Section ${args.section} of ${r.course ?? 'course'} [${r.courseId}] on ${r.site.alias}.`;
        const lines: string[] = [head, DATA_NOTE];
        for (const s of r.sections) {
          lines.push(`\n## ${s.number}. ${s.name}${s.available ? '' : ' (not available yet)'}`);
          if (s.summary) lines.push(s.summary);
          for (const i of s.items) {
            lines.push(itemLine(i));
            if (i.description) lines.push(indentBlock(i.description, '  > '));
            if (i.files?.length) lines.push(...fileLines(i.files, '  '));
          }
        }
        return result(lines.join('\n'), args.section === undefined ? 'Ask for one section, or leave include_files off.' : 'Use get_course_item with a cmid for one item in full.');
      }),
  );

  // ---- get_course_item -------------------------------------------------------------------------
  server.registerTool(
    'get_course_item',
    {
      title: 'One course activity',
      description:
        "One activity in full by cmid: description, dates, completion, files, a page's text, a link's URL, quiz or assignment settings.",
      inputSchema: lean(z.object({ site: siteArg, cmid: id('Activity id (cmid).'), refresh: refreshArg })),
      annotations: READ,
    },
    async (args) =>
      guarded('get_course_item', args, async () => {
        const { site, item } = await service.courseItem(args.site, args.cmid, args.refresh);
        const lines = [`${item.type} [cmid ${item.cmid}] in course ${item.course ?? item.course_id} [${item.course_id}] on ${site.alias}${item.section ? `, section "${item.section}"` : ''}.`, DATA_NOTE];
        lines.push(`# ${item.name}`);
        if (!item.available) lines.push('Not available to the student yet.');
        for (const d of item.dates) if (d.at) lines.push(`- ${d.label}: ${d.at}`);
        if (item.done !== null) lines.push(`- Done: ${item.done ? 'yes' : 'no'}`);
        if (item.assignment) {
          const a = item.assignment;
          lines.push(`- Assignment id ${a.id}${a.opens ? `, opens ${a.opens}` : ''}${a.due ? `, due ${a.due}` : ''}${a.cutoff ? `, cut-off ${a.cutoff}` : ''}${a.max_grade !== null ? `, max grade ${a.max_grade}` : ''}${a.team ? ', group submission' : ''}`);
        }
        if (item.quiz) {
          const q = item.quiz;
          lines.push(
            `- Quiz${q.opens ? `, opens ${q.opens}` : ''}${q.closes ? `, closes ${q.closes}` : ''}${q.time_limit_minutes ? `, time limit ${q.time_limit_minutes} min` : ''}` +
              `, attempts ${q.attempts_allowed ?? 'unlimited'}${q.max_grade !== null ? `, max grade ${q.max_grade}` : ''}`,
          );
        }
        if (item.url) lines.push(`- Link: ${item.url}`);
        // Files first: the description and page text are long, and a cut must never hide the files.
        if (item.files?.length) lines.push('', '## Files (area "content")', ...fileLines(item.files, ''));
        if (item.intro_files.length) lines.push('', '## Files attached to the description (area "intro")', ...fileLines(item.intro_files, ''));
        if (item.files?.length || item.intro_files.length) lines.push('', DOWNLOAD_HINT);
        if (item.description) lines.push('', '## Description', item.description);
        if (item.content) lines.push('', '## Page content', item.content);
        return result(lines.join('\n'), 'The page text was cut; the rest is in Moodle.');
      }),
  );

  // ---- get_upcoming_deadlines ------------------------------------------------------------------
  server.registerTool(
    'get_upcoming_deadlines',
    {
      title: 'Upcoming deadlines',
      description:
        `Work still to do, soonest first (assignments due, quizzes closing, other deadlines): the next \`days\` days plus overdue items from the last ${OVERDUE_DAYS} days. ` +
        'Submitted or completed items drop off.',
      inputSchema: lean(z.object({
        site: siteArg,
        days: z.number().int().min(1).max(366).default(14),
        course: course('Only this course: id or part of its name.').optional(),
        include_overdue: z.boolean().default(true),
        refresh: refreshArg,
      })),
      annotations: READ,
    },
    async (args) =>
      guarded('get_upcoming_deadlines', args, async () => {
        const courseId = args.course === undefined ? undefined : await service.resolveCourse(args.site, args.course, args.refresh);
        const r = await service.deadlines(args.site, { days: args.days, courseId, includeOverdue: args.include_overdue, refresh: args.refresh });
        const now = Date.now();
        const deadlines = r.deadlines.map(({ due_ts, ...d }) => ({ ...d, due: isoLocal(due_ts), relative: relative(due_ts, now) }));
        const scope = `next ${args.days} day(s)${args.include_overdue ? ' plus overdue' : ''}${courseId ? ` in course ${courseId}` : ''} (${isoLocal(r.from)} to ${isoLocal(r.to)})`;
        const lines = deadlines.length ? [`${deadlines.length} deadline(s) on ${r.site.alias}, ${scope}.`, DATA_NOTE] : [`Nothing due on ${r.site.alias} (${scope}).`];
        for (const d of deadlines) {
          lines.push(
            `- ${d.overdue ? '**OVERDUE** ' : ''}${d.due} (${d.relative}) — ${d.type || 'event'}${d.event && d.event !== 'due' ? ` (${d.event})` : ''} "${d.name}"` +
              `${d.course ? ` — ${d.course}` : ''}${d.course_id ? ` [course ${d.course_id}]` : ''}${d.cmid ? ` [cmid ${d.cmid}]` : ''}${d.action ? ` — ${d.action}` : ''}`,
          );
        }
        if (r.truncated) lines.push('\nMore deadlines exist than were returned: use fewer days or a course.');
        return result(lines.join('\n'), 'Use fewer days or a course.');
      }),
  );

  // ---- list_assignments ------------------------------------------------------------------------
  server.registerTool(
    'list_assignments',
    {
      title: 'List assignments',
      description:
        "Assignments by due date (id, cmid, dates, max grade, start of the instructions) in the student's current courses, or in one course (also one hidden on the Dashboard).",
      inputSchema: lean(z.object({ site: siteArg, course: course('Only this course: id or part of its name.').optional(), refresh: refreshArg })),
      annotations: READ,
    },
    async (args) =>
      guarded('list_assignments', args, async () => {
        const courseId = args.course === undefined ? undefined : await service.resolveCourse(args.site, args.course, args.refresh);
        const r = await service.assignments(args.site, courseId, args.refresh);
        const now = Date.now();
        const assignments = r.assignments.map(({ due_ts: _due, ...a }) => a);
        const lines = assignments.length ? [`${assignments.length} assignment(s) on ${r.site.alias}.`, DATA_NOTE] : [`No assignments on ${r.site.alias}${courseId ? ` in course ${courseId}` : ''}.`];
        for (const [i, a] of r.assignments.entries()) {
          lines.push(
            `- [id ${a.id}, cmid ${a.cmid}] ${a.name} — ${a.course} [course ${a.course_id}] — ${a.opens ? `opens ${a.opens}, ` : ''}${when(a.due_ts, now)}` +
              `${a.cutoff ? `, cut-off ${a.cutoff}` : ''}${a.max_grade !== null ? ` — max grade ${a.max_grade}` : ''}${a.team ? ' — group' : ''}`,
          );
          if (assignments[i]!.intro) lines.push(`  > ${assignments[i]!.intro.replace(/\s*\n\s*/g, ' ')}`);
        }
        return result(lines.join('\n'), 'Give a course.');
      }),
  );

  // ---- get_submission_status -------------------------------------------------------------------
  server.registerTool(
    'get_submission_status',
    {
      title: 'Submission status',
      description:
        "The student's own submission for one assignment (assignment_id or cmid): status, files and text handed in, grade and feedback once released.",
      inputSchema: lean(z.object({
        site: siteArg,
        assignment_id: id('From list_assignments.').optional(),
        cmid: id('The assignment\'s cmid.').optional(),
        refresh: refreshArg,
      })),
      annotations: READ,
    },
    async (args) =>
      guarded('get_submission_status', args, async () => {
        const r = await service.submissionStatus(args.site, { assignmentId: args.assignment_id, cmid: args.cmid }, args.refresh);
        const s = r.status;
        const lines = [
          `Assignment ${r.assignmentId}${r.cmid ? ` [cmid ${r.cmid}]` : ''} on ${r.site.alias}: ${s.team ? 'group ' : ''}submission ${s.status}${s.own_status ? ` (the student's own: ${s.own_status})` : ''}${s.last_modified ? `, last changed ${s.last_modified}` : ''}${s.attempt && s.attempt > 1 ? `, attempt ${s.attempt}` : ''}.`,
          `Grading: ${s.graded ? 'graded' : 'not graded'}${s.grading_status ? ` (${s.grading_status})` : ''}${s.locked ? '; submissions locked' : ''}${s.extension_due ? `; extension until ${s.extension_due}` : ''}.`,
          submitLine(s),
          DATA_NOTE,
        ];
        if (s.files.length) lines.push('## Files handed in (area "submission")', ...fileLines(s.files, ''));
        if (s.online_text) lines.push('## Online text', s.online_text);
        if (s.feedback) {
          lines.push('## Feedback');
          if (s.feedback.grade) lines.push(`Grade: ${s.feedback.grade}${s.feedback.graded_at ? ` (graded ${s.feedback.graded_at})` : ''}`);
          else if (s.feedback.graded_at) lines.push(`Graded ${s.feedback.graded_at} (no grade shown)`);
          if (s.feedback.comments) lines.push(s.feedback.comments);
          if (s.feedback.files.length) lines.push('### Feedback files (area "feedback")', ...fileLines(s.feedback.files, ''));
        }
        if (s.files.length || s.feedback?.files.length) {
          lines.push('', r.cmid ? DOWNLOAD_HINT : 'To save one of these files, download_file needs the assignment\'s cmid: find it with list_assignments (course: its course).');
        }
        return result(lines.join('\n'), 'The online text or feedback was cut; the rest is in Moodle.');
      }),
  );

  // ---- get_grades ------------------------------------------------------------------------------
  server.registerTool(
    'get_grades',
    {
      title: 'Grades',
      description:
        "The student's own grades. Without course: every course's total in one call, enough for how the student is doing overall. With course: that course's grade items with range, weight and feedback; only when the student asks about one course or its items.",
      inputSchema: lean(z.object({ site: siteArg, course: course('Course id or part of its name; omit for all courses.').optional(), refresh: refreshArg })),
      annotations: READ,
    },
    async (args) =>
      guarded('get_grades', args, async () => {
        const r = await service.grades(args.site, args.course === undefined ? undefined : await service.resolveCourse(args.site, args.course, args.refresh), args.refresh);
        const lines: string[] = [];
        if (r.courses) {
          lines.push(`Course totals on ${r.site.alias} (${r.courses.length} course(s)).`, DATA_NOTE);
          for (const c of r.courses) lines.push(`- [${c.course_id}] ${c.course ?? 'Unknown course'}: ${c.grade ?? 'no grade yet'}`);
        } else if (r.items) {
          lines.push(`Grades in ${r.course ?? 'course'} [${r.courseId}] on ${r.site.alias} (${r.items.length} item(s)).`, DATA_NOTE);
          for (const g of r.items) {
            const extra = [g.range && `range ${g.range}`, g.percentage && g.percentage, g.weight && `weight ${g.weight}`].filter(Boolean).join(', ');
            lines.push(
              `- ${g.type === 'course' ? '**' : ''}${g.name}${g.type === 'course' ? '**' : ''}${g.module ? ` (${g.module})` : g.type === 'manual' ? ' (manual item)' : ''}: ` +
                // A hidden grade shows nothing else of it (percentage and feedback would reveal it).
                (g.hidden
                  ? 'hidden by the teacher'
                  : `${g.grade ?? 'no grade yet'}${extra ? ` (${extra})` : ''}${g.graded_at ? `, graded ${g.graded_at.slice(0, 10)}` : ''}`) +
                `${g.cmid ? ` [cmid ${g.cmid}]` : ''}`,
            );
            if (g.feedback && !g.hidden) lines.push(indentBlock(g.feedback, '  > '));
          }
        }
        return result(lines.join('\n'), r.courses ? 'Ask for one course.' : 'Use get_submission_status for one assignment\'s full feedback.');
      }),
  );
}
