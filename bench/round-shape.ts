/**
 * Rounds a site shape (from `smoke --shape`) into a generic one fit to commit: text lengths to
 * the nearest 50 characters, file sizes to the nearest 100 KB, course order reversed. Usage:
 *   node bench/round-shape.ts <shape.json> > bench/shape-default.json
 */
import fs from 'node:fs';
import type { SiteShape } from '../src/shape.ts';

const r50 = (n: number) => Math.round(n / 50) * 50;
const kb100 = (n: number) => (n ? Math.max(102_400, Math.round(n / 102_400) * 102_400) : 0);
const s = JSON.parse(fs.readFileSync(process.argv[2]!, 'utf8')) as SiteShape;
const out: SiteShape = {
  ...s,
  courses: s.courses
    .map((c) => ({
      ...c,
      fullname_len: r50(c.fullname_len) || 30,
      summary_len: r50(c.summary_len),
      sections: c.sections.map((x) => ({
        name_len: Math.max(5, Math.round(x.name_len / 10) * 10),
        summary_len: r50(x.summary_len),
        modules: x.modules.map((m) => ({
          ...m,
          name_len: Math.max(5, Math.round(m.name_len / 10) * 10),
          description_len: r50(m.description_len),
          detail_len: m.detail_len === null ? null : r50(m.detail_len),
          files: m.files.map((f) => ({ ...f, bytes: kb100(f.bytes) })),
        })),
      })),
      assignments: c.assignments.map((a) => ({ ...a, intro_len: r50(a.intro_len) })),
    }))
    .reverse(),
};
process.stdout.write(`${JSON.stringify(out)}\n`);
