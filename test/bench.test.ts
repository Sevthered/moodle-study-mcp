import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Service } from '../src/service.js';
import { SiteStore } from '../src/config/sites.js';
import { Limiter } from '../src/moodle/limiter.js';
import { MemoryTokenStore } from './fixtures/memory-token-store.js';
import { startBenchSite, type BenchSite } from '../bench/site.ts';
import { TOKEN } from '../bench/generate.ts';
import { scenarios } from '../bench/scenarios.ts';
import type { SiteShape } from '../src/shape.js';

const shape = JSON.parse(fs.readFileSync(path.join(import.meta.dirname, '../bench/shape-default.json'), 'utf8')) as SiteShape;
let site: BenchSite;
let service: Service;

beforeAll(async () => {
  site = await startBenchSite(shape);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mss-bench-'));
  const tokens = new MemoryTokenStore();
  service = new Service({ sites: new SiteStore(path.join(dir, 'sites.json')), tokens, limiterFactory: () => new Limiter(4, 0), allowHttp: true });
  const { site: s } = await service.addSite({ url: site.wwwroot });
  await tokens.set(s, TOKEN);
});
afterAll(() => site.close());

const modules = (s: SiteShape) => s.courses.flatMap((c) => c.sections.flatMap((x) => x.modules));

describe('bench site (generated from a shape)', () => {
  it('measures back to the shape it was generated from: courses, sections, modules, files, events, grades', async () => {
    const back = await service.shape();
    expect(back.courses.length).toBe(shape.courses.length);
    back.courses.forEach((c, i) => {
      const want = shape.courses[i]!;
      expect(c.sections.length).toBe(want.sections.length);
      expect(c.sections.map((x) => x.modules.map((m) => m.mod))).toEqual(want.sections.map((x) => x.modules.map((m) => m.mod)));
      expect(c.assignments.length).toBe(want.assignments.length);
      expect(c.grade_items).toBe(want.grade_items);
    });
    expect(modules(back).map((m) => m.files.length)).toEqual(modules(shape).map((m) => m.files.length));
    expect(back.events.length).toBe(shape.events.length);
    expect(back.events.map((e) => e.mod).sort()).toEqual(shape.events.map((e) => e.mod).sort());
    // Text lengths land near the shape's (generated prose, HTML-wrapped).
    const near = (a: number, b: number) => Math.abs(a - b) <= Math.max(12, b * 0.05);
    expect(modules(back).every((m, k) => near(m.description_len, modules(shape)[k]!.description_len))).toBe(true);
  });

  it('serves what the tools need: deadlines, contents, grades, and a readable PDF', async () => {
    const d = await service.deadlines(undefined, { days: 7, includeOverdue: true });
    expect(d.deadlines.length).toBeGreaterThan(0);
    const g = await service.grades(undefined);
    expect(g.courses?.length).toBeGreaterThan(0);
    const course = site.data.courses.find((c) => c.accessible && c.sections.some((s) => (s.modules as Array<Record<string, unknown>>).some((m) => m.modname === 'resource')))!;
    const contents = await service.courseContents(undefined, course.id, { includeFiles: true });
    expect(contents).toBeTruthy();
    const pdfModule = course.sections.flatMap((s) => s.modules as Array<Record<string, unknown>>).find((m) => (m.contents as Array<Record<string, unknown>>).some((f) => f.mimetype === 'application/pdf'))!;
    const file = (pdfModule.contents as Array<Record<string, unknown>>).find((f) => f.mimetype === 'application/pdf')!;
    const r = await service.readFile(undefined, { cmid: pdfModule.id as number, file: file.filename as string, area: 'content' });
    expect(JSON.stringify(r)).toContain('Page 1');
  });

  it('resolves an assignment by cmid like Moodle (instance = assignment id)', async () => {
    const a = site.data.courses.flatMap((c) => c.assignments)[0]!;
    const r = await service.submissionStatus(undefined, { cmid: a.cmid as number });
    expect(r).toBeTruthy();
  });

  it('builds five scenarios with real checks: an empty run fails every one', () => {
    const list = scenarios(site.data);
    expect(list.map((x) => x.id)).toEqual(['due-week', 'prepare-assignment', 'grades', 'download-topic', 'study-pdf']);
    const empty = { answer: '', tools: [], downloadDir: fs.mkdtempSync(path.join(os.tmpdir(), 'mss-bench-empty-')) };
    for (const sc of list) {
      const checks = sc.check(empty);
      expect(checks.length, sc.id).toBeGreaterThan(0);
      expect(checks.every((c) => !c.ok), sc.id).toBe(true);
    }
  });
});
