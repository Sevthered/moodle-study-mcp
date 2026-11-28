import type { McpServer } from '@modelcontextprotocol/server';
import * as z from 'zod';
import type { Service } from '../service.js';
import { OVERDUE_DAYS } from '../service.js';
import type { ContentItem, FileInfo } from '../study/project.js';
import { isoLocal, relative } from '../text.js';
import { DATA_NOTE, READ, guarded, refreshArg, result, siteArg } from './common.js';

const id = (what: string) => z.number().int().positive().describe(what);

// ---- output schemas --------------------------------------------------------------------------

const fileInfo = z.object({ name: z.string(), size: z.number().nullable(), mimetype: z.string().nullable(), modified: z.string().nullable() });
const itemDate = z.object({ label: z.string(), at: z.string().nullable() });
const contentItem = z.object({
  cmid: z.number(),
  name: z.string(),
  type: z.string(),
  available: z.boolean(),
  dates: z.array(itemDate),
  done: z.boolean().nullable(),
  description: z.string().optional(),
  files: z.array(fileInfo).optional(),
});
const contentSection = z.object({ number: z.number(), name: z.string(), available: z.boolean(), summary: z.string().optional(), items: z.array(contentItem) });

// ---- text rendering --------------------------------------------------------------------------

const size = (n: number | null) => (n === null ? '' : n >= 1_048_576 ? ` ${(n / 1_048_576).toFixed(1)} MB` : ` ${Math.max(1, Math.round(n / 1024))} KB`);
const fileLines = (files: FileInfo[], indent: string) => files.map((f) => `${indent}- file: ${f.name}${size(f.size)}`);
const DOWNLOAD_HINT = 'To read a file\'s text: read_file; to save a file to the student\'s computer: download_file — both with this cmid, the file name as listed and its area.';
const when = (ts: number | null, now: number) => (ts ? `${isoLocal(ts)} (${relative(ts, now)})` : 'no date');

function itemLine(i: ContentItem): string {
  const bits = [`[cmid ${i.cmid}] ${i.type}: ${i.name}`];
  for (const d of i.dates) if (d.at) bits.push(`${d.label} ${d.at}`);
  if (i.done === true) bits.push('done');
  if (!i.available) bits.push('not available yet');
  return `- ${bits.join(' — ')}`;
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
        'The structure of one course. Without section: a compact outline — every section with its activities and resources ' +
        '(cmid, type, name, dates such as opens/due, done or not). With section: that section in full, with its summary and the ' +
        'descriptions of its items. include_files lists the files inside resources and folders (names and sizes only). ' +
        'Use the outline first, then drill into one section, or call get_course_item with a cmid for one activity.',
      inputSchema: z.object({
        site: siteArg,
        course_id: id('Course id from list_courses.'),
        section: z.number().int().min(0).max(1000).optional().describe('Section number from the outline (0 is the general section).'),
        include_files: z.boolean().default(false).describe('List files inside resources and folders.'),
        refresh: refreshArg,
      }),
      outputSchema: z.object({ site: z.string(), course_id: z.number(), course: z.string().nullable(), sections: z.array(contentSection) }),
      annotations: READ,
    },
    async (args) =>
      guarded('get_course_contents', args, async () => {
        const r = await service.courseContents(args.site, args.course_id, { section: args.section, includeFiles: args.include_files, refresh: args.refresh });
        const items = r.sections.reduce((n, s) => n + s.items.length, 0);
        const head =
          args.section === undefined
            ? `Outline of ${r.course ?? 'course'} [${r.courseId}] — ${r.sections.length} section(s), ${items} item(s).`
            : `Section ${args.section} of ${r.course ?? 'course'} [${r.courseId}].`;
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
        return result(
          lines.join('\n'),
          { site: r.site.alias, course_id: r.courseId, course: r.course, sections: r.sections },
          'Ask for one section, or leave include_files off.',
        );
      }),
  );

  // ---- get_course_item -------------------------------------------------------------------------
  server.registerTool(
    'get_course_item',
    {
      title: 'One course activity',
      description:
        'Full detail of one activity or resource by its cmid (from get_course_contents, list_assignments or get_upcoming_deadlines): ' +
        'its description, dates, completion, files (names and sizes), the text of a page, a link\'s URL, quiz timing and attempts, or ' +
        'an assignment\'s due and cut-off dates. Use get_submission_status for the student\'s own submission and feedback.',
      inputSchema: z.object({ site: siteArg, cmid: id('Course module id (cmid).'), refresh: refreshArg }),
      outputSchema: z.object({
        site: z.string(),
        item: contentItem.extend({
          course_id: z.number(),
          course: z.string().nullable(),
          section: z.string().nullable(),
          description: z.string().nullable(),
          url: z.string().nullable(),
          content: z.string().nullable(),
          intro_files: z.array(fileInfo),
          quiz: z
            .object({
              opens: z.string().nullable(),
              closes: z.string().nullable(),
              time_limit_minutes: z.number().nullable(),
              attempts_allowed: z.number().nullable(),
              max_grade: z.number().nullable(),
            })
            .nullable(),
          assignment: z
            .object({ id: z.number(), opens: z.string().nullable(), due: z.string().nullable(), cutoff: z.string().nullable(), max_grade: z.number().nullable(), team: z.boolean() })
            .nullable(),
        }),
      }),
      annotations: READ,
    },
    async (args) =>
      guarded('get_course_item', args, async () => {
        const { site, item } = await service.courseItem(args.site, args.cmid, args.refresh);
        const lines = [`${item.type} [cmid ${item.cmid}] in course ${item.course ?? item.course_id} [${item.course_id}]${item.section ? `, section "${item.section}"` : ''}.`, DATA_NOTE];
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
        if (item.description) lines.push('', '## Description', item.description);
        if (item.content) lines.push('', '## Page content', item.content);
        if (item.files?.length) lines.push('', '## Files (area "content")', ...fileLines(item.files, ''));
        if (item.intro_files.length) lines.push('', '## Files attached to the description (area "intro")', ...fileLines(item.intro_files, ''));
        if (item.files?.length || item.intro_files.length) lines.push('', DOWNLOAD_HINT);
        return result(lines.join('\n'), { site: site.alias, item }, 'The page text was cut; the rest is in Moodle.');
      }),
  );

  // ---- get_upcoming_deadlines ------------------------------------------------------------------
  const deadline = z.object({
    name: z.string(),
    course_id: z.number().nullable(),
    course: z.string().nullable(),
    type: z.string(),
    event: z.string(),
    due: z.string().nullable(),
    relative: z.string(),
    overdue: z.boolean(),
    cmid: z.number().nullable(),
    action: z.string().nullable(),
  });
  server.registerTool(
    'get_upcoming_deadlines',
    {
      title: 'Upcoming deadlines',
      description:
        'Things the student still has to do, soonest first — assignment due dates, quiz closing times and other activity deadlines ' +
        `(Moodle's timeline). Covers the next \`days\` days (default 14), plus overdue items from the last ${OVERDUE_DAYS} days unless ` +
        'include_overdue is false. Optional course_id limits it to one course. Items already submitted or completed drop off.',
      inputSchema: z.object({
        site: siteArg,
        days: z.number().int().min(1).max(366).default(14).describe('How many days ahead to look.'),
        course_id: id('Only this course (id from list_courses).').optional(),
        include_overdue: z.boolean().default(true),
        refresh: refreshArg,
      }),
      outputSchema: z.object({ site: z.string(), from: z.string().nullable(), to: z.string().nullable(), deadlines: z.array(deadline), truncated: z.boolean() }),
      annotations: READ,
    },
    async (args) =>
      guarded('get_upcoming_deadlines', args, async () => {
        const r = await service.deadlines(args.site, { days: args.days, courseId: args.course_id, includeOverdue: args.include_overdue, refresh: args.refresh });
        const now = Date.now();
        const deadlines = r.deadlines.map(({ due_ts, ...d }) => ({ ...d, due: isoLocal(due_ts), relative: relative(due_ts, now) }));
        const scope = `next ${args.days} day(s)${args.include_overdue ? ' plus overdue' : ''}${args.course_id ? ` in course ${args.course_id}` : ''}`;
        const lines = deadlines.length ? [`${deadlines.length} deadline(s) on ${r.site.alias}, ${scope}.`, DATA_NOTE] : [`Nothing due on ${r.site.alias} (${scope}).`];
        for (const d of deadlines) {
          lines.push(
            `- ${d.overdue ? '**OVERDUE** ' : ''}${d.due} (${d.relative}) — ${d.type} "${d.name}"${d.course ? ` — ${d.course}` : ''}` +
              `${d.cmid ? ` [cmid ${d.cmid}]` : ''}${d.action ? ` — ${d.action}` : ''}`,
          );
        }
        if (r.truncated) lines.push('\nMore deadlines exist than were returned: use fewer days or a course_id.');
        return result(
          lines.join('\n'),
          { site: r.site.alias, from: isoLocal(r.from), to: isoLocal(r.to), deadlines, truncated: r.truncated },
          'Use fewer days or a course_id.',
        );
      }),
  );

  // ---- list_assignments ------------------------------------------------------------------------
  const assignment = z.object({
    id: z.number(),
    cmid: z.number(),
    name: z.string(),
    course_id: z.number(),
    course: z.string(),
    opens: z.string().nullable(),
    due: z.string().nullable(),
    cutoff: z.string().nullable(),
    max_grade: z.number().nullable(),
    team: z.boolean(),
    intro: z.string(),
  });
  server.registerTool(
    'list_assignments',
    {
      title: 'List assignments',
      description:
        'Assignments in the student\'s current courses (or one course with course_id; courses hidden on the Moodle Dashboard are ' +
        'only included that way), sorted by due date: id, cmid, name, course, ' +
        'open/due/cut-off dates, maximum grade and the start of the instructions. Use get_submission_status with the id for what the ' +
        'student has handed in, and get_course_item with the cmid for the full instructions.',
      inputSchema: z.object({ site: siteArg, course_id: id('Only this course (id from list_courses).').optional(), refresh: refreshArg }),
      outputSchema: z.object({ site: z.string(), assignments: z.array(assignment) }),
      annotations: READ,
    },
    async (args) =>
      guarded('list_assignments', args, async () => {
        const r = await service.assignments(args.site, args.course_id, args.refresh);
        const now = Date.now();
        const assignments = r.assignments.map(({ due_ts: _due, ...a }) => a);
        const lines = assignments.length ? [`${assignments.length} assignment(s) on ${r.site.alias}.`, DATA_NOTE] : [`No assignments on ${r.site.alias}${args.course_id ? ` in course ${args.course_id}` : ''}.`];
        for (const [i, a] of r.assignments.entries()) {
          lines.push(`- [id ${a.id}, cmid ${a.cmid}] ${a.name} — ${a.course} — due ${when(a.due_ts, now)}${a.cutoff ? `, cut-off ${a.cutoff}` : ''}${a.team ? ' — group' : ''}`);
          if (assignments[i]!.intro) lines.push(`  > ${assignments[i]!.intro.replace(/\s*\n\s*/g, ' ')}`);
        }
        return result(lines.join('\n'), { site: r.site.alias, assignments }, 'Give a course_id.');
      }),
  );

  // ---- get_submission_status -------------------------------------------------------------------
  server.registerTool(
    'get_submission_status',
    {
      title: 'Submission status',
      description:
        'The student\'s own submission for one assignment: status (new, draft, submitted, reopened), when it was last changed, the ' +
        'files and online text handed in, whether it is graded, and the grade and teacher feedback once released. Give assignment_id ' +
        '(from list_assignments) or cmid (from get_upcoming_deadlines or get_course_contents).',
      inputSchema: z.object({
        site: siteArg,
        assignment_id: id('Assignment id from list_assignments.').optional(),
        cmid: id('Course module id of the assignment.').optional(),
        refresh: refreshArg,
      }),
      outputSchema: z.object({
        site: z.string(),
        assignment_id: z.number(),
        cmid: z.number().nullable(),
        status: z.string(),
        team: z.boolean(),
        own_status: z.string().nullable(),
        attempt: z.number().nullable(),
        last_modified: z.string().nullable(),
        locked: z.boolean(),
        can_edit: z.boolean(),
        can_submit: z.boolean(),
        grading_status: z.string().nullable(),
        graded: z.boolean(),
        extension_due: z.string().nullable(),
        files: z.array(fileInfo),
        online_text: z.string().nullable(),
        feedback: z.object({ grade: z.string().nullable(), graded_at: z.string().nullable(), comments: z.string().nullable(), files: z.array(fileInfo) }).nullable(),
      }),
      annotations: READ,
    },
    async (args) =>
      guarded('get_submission_status', args, async () => {
        const r = await service.submissionStatus(args.site, { assignmentId: args.assignment_id, cmid: args.cmid }, args.refresh);
        const s = r.status;
        const lines = [
          `Assignment ${r.assignmentId}${r.cmid ? ` [cmid ${r.cmid}]` : ''}: ${s.team ? 'group ' : ''}submission ${s.status}${s.own_status ? ` (the student's own: ${s.own_status})` : ''}${s.last_modified ? `, last changed ${s.last_modified}` : ''}${s.attempt && s.attempt > 1 ? `, attempt ${s.attempt}` : ''}.`,
          `Grading: ${s.graded ? 'graded' : 'not graded'}${s.grading_status ? ` (${s.grading_status})` : ''}${s.locked ? '; submissions locked' : ''}${s.extension_due ? `; extension until ${s.extension_due}` : ''}.`,
          DATA_NOTE,
        ];
        if (s.files.length) lines.push('## Files handed in (area "submission")', ...fileLines(s.files, ''));
        if (s.online_text) lines.push('## Online text', s.online_text);
        if (s.feedback) {
          lines.push('## Feedback');
          if (s.feedback.grade) lines.push(`Grade: ${s.feedback.grade}${s.feedback.graded_at ? ` (graded ${s.feedback.graded_at})` : ''}`);
          if (s.feedback.comments) lines.push(s.feedback.comments);
          if (s.feedback.files.length) lines.push('### Feedback files (area "feedback")', ...fileLines(s.feedback.files, ''));
        }
        if (s.files.length || s.feedback?.files.length) {
          lines.push('', r.cmid ? DOWNLOAD_HINT : 'To save one of these files, download_file needs the assignment\'s cmid: find it with list_assignments (course_id of its course).');
        }
        return result(lines.join('\n'), { site: r.site.alias, assignment_id: r.assignmentId, cmid: r.cmid, ...s }, 'The online text or feedback was cut; the rest is in Moodle.');
      }),
  );

  // ---- get_grades ------------------------------------------------------------------------------
  const gradeItem = z.object({
    name: z.string(),
    type: z.string(),
    module: z.string().nullable(),
    cmid: z.number().nullable(),
    grade: z.string().nullable(),
    range: z.string().nullable(),
    percentage: z.string().nullable(),
    weight: z.string().nullable(),
    feedback: z.string().nullable(),
    graded_at: z.string().nullable(),
    hidden: z.boolean(),
  });
  server.registerTool(
    'get_grades',
    {
      title: 'Grades',
      description:
        'The student\'s own grades. Without course_id: the course total for every course (past ones too). With course_id: every grade ' +
        'item of that course — grade, range, percentage, weight and the teacher\'s feedback. Ungraded items have grade null.',
      inputSchema: z.object({ site: siteArg, course_id: id('Course id from list_courses.').optional(), refresh: refreshArg }),
      outputSchema: z.object({
        site: z.string(),
        course_id: z.number().nullable(),
        course: z.string().nullable(),
        courses: z.array(z.object({ course_id: z.number(), course: z.string().nullable(), grade: z.string().nullable() })).nullable(),
        items: z.array(gradeItem).nullable(),
      }),
      annotations: READ,
    },
    async (args) =>
      guarded('get_grades', args, async () => {
        const r = await service.grades(args.site, args.course_id, args.refresh);
        const lines: string[] = [];
        if (r.courses) {
          lines.push(`Course totals on ${r.site.alias} (${r.courses.length} course(s)).`, DATA_NOTE);
          for (const c of r.courses) lines.push(`- [${c.course_id}] ${c.course ?? 'Unknown course'}: ${c.grade ?? 'no grade yet'}`);
        } else if (r.items) {
          lines.push(`Grades in ${r.course ?? 'course'} [${r.courseId}] (${r.items.length} item(s)).`, DATA_NOTE);
          for (const g of r.items) {
            const extra = [g.range && `range ${g.range}`, g.percentage && g.percentage, g.weight && `weight ${g.weight}`].filter(Boolean).join(', ');
            lines.push(`- ${g.type === 'course' ? '**' : ''}${g.name}${g.type === 'course' ? '**' : ''}: ${g.hidden ? 'hidden' : (g.grade ?? '–')}${extra ? ` (${extra})` : ''}${g.cmid ? ` [cmid ${g.cmid}]` : ''}`);
            if (g.feedback) lines.push(indentBlock(g.feedback, '  > '));
          }
        }
        return result(
          lines.join('\n'),
          { site: r.site.alias, course_id: r.courseId, course: r.course, courses: r.courses, items: r.items },
          'Ask for one course.',
        );
      }),
  );
}
