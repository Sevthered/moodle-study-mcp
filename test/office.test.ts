import { describe, expect, it } from 'vitest';
import { strToU8, zipSync } from 'fflate';
import { OfficeError, extractOffice } from '../src/files/office.js';
import { docKind } from '../src/files/kinds.js';
import { decodePng, isPng } from '../src/files/png.js';
import { makePng, stripes } from './fixtures/make-office.js';

const X = '<?xml version="1.0" encoding="UTF-8"?>';
const W = 'xmlns:w="w" xmlns:mc="mc"';
const rels = (...r: Array<[string, string, string]>) => `${X}<Relationships>${r.map(([id, type, target]) => `<Relationship Id="${id}" Type="http://x/relationships/${type}" Target="${target}"/>`).join('')}</Relationships>`;
const zip = (files: Record<string, string | Uint8Array>, level: 0 | 6 = 6) =>
  zipSync(Object.fromEntries(Object.entries(files).map(([k, v]) => [k, typeof v === 'string' ? strToU8(v) : v])), { level });
const text = (units: ReturnType<typeof extractOffice>) => units.map((u) => u.text).join('\n');
const run = (f: () => unknown) => {
  try {
    f();
  } catch (e) {
    return e;
  }
  return null;
};

describe('zip safety', () => {
  it('refuses stored entries that declare a smaller size (many entries sharing one payload)', () => {
    const payload = new Uint8Array(2_000_000);
    const z = zip({ 'xl/workbook.xml': '<workbook/>', 'xl/worksheets/s1.xml': payload }, 0);
    // Lie in the central directory: declare 1 byte for the 2 MB stored entry.
    const dv = new DataView(z.buffer);
    const cdOff = dv.getUint32(z.length - 22 + 16, true);
    for (let off = cdOff; dv.getUint32(off, true) === 0x02014b50; off += 46 + dv.getUint16(off + 28, true) + dv.getUint16(off + 30, true) + dv.getUint16(off + 32, true)) {
      if (dv.getUint32(off + 24, true) === payload.length) dv.setUint32(off + 24, 1, true);
    }
    const err = run(() => extractOffice('xlsx', z, 2_000_000));
    expect(err).toBeInstanceOf(OfficeError);
  });

  it('counts the compressed size too, and caps entries', () => {
    const big = new Uint8Array(51 * 1_048_576);
    expect((run(() => extractOffice('docx', zip({ 'word/document.xml': big }, 0), 2_000_000)) as OfficeError).reason).toBe('too_big');
  });

  it('caps the ZIP listing (long names, total size)', () => {
    const files: Record<string, string> = {};
    for (let i = 0; i < 50; i++) files[`${'n'.repeat(5000)}${i}.txt`] = 'x';
    const units = extractOffice('zip', zip(files), 10_000);
    expect(units[0]!.text.length).toBeLessThanOrEqual(10_000);
    expect(units[0]!.cut).toBe(true);
    expect(units[0]!.text).toContain('…');
  });
});

describe('DOCX', () => {
  const docx = (body: string, styles?: string) =>
    zip({ 'word/document.xml': `${X}<w:document ${W}><w:body>${body}</w:body></w:document>`, ...(styles ? { 'word/styles.xml': styles } : {}) });
  const p = (t: string, style?: string) => `<w:p><w:pPr>${style ? `<w:pStyle w:val="${style}"/>` : ''}</w:pPr><w:r><w:t>${t}</w:t></w:r></w:p>`;

  it('keeps the text around a text box anchored in a paragraph, once', () => {
    const body = `<w:p><w:r><w:t>Before</w:t></w:r><w:r><mc:AlternateContent><mc:Choice>${p('Box')}</mc:Choice><mc:Fallback xmlns:v="v"><w:t>Box</w:t></mc:Fallback></mc:AlternateContent></w:r><w:r><w:t>After</w:t></w:r></w:p>`;
    expect(text(extractOffice('docx', docx(body), 2_000_000))).toBe('Before\nBox\nAfter');
  });

  it('handles nested tables without losing outer cells; top-level tables get a separator row', () => {
    const inner = `<w:tbl><w:tr><w:tc>${p('x')}</w:tc><w:tc>${p('y')}</w:tc></w:tr></w:tbl>`;
    const body = `<w:tbl><w:tr><w:tc>${p('A')}</w:tc><w:tc>${p('B-before')}${inner}</w:tc></w:tr><w:tr><w:tc>${p('C')}</w:tc><w:tc>${p('D')}</w:tc></w:tr></w:tbl>`;
    expect(text(extractOffice('docx', docx(body), 2_000_000))).toBe('| A | B-before \\| x \\| y \\| |\n|---|---|\n| C | D |');
  });

  it('finds headings from styles.xml (localised ids like Catalan "Ttol1") and outline levels', () => {
    const styles = `${X}<w:styles ${W}><w:style w:type="paragraph" w:styleId="Ttol1"><w:name w:val="heading 1"/></w:style><w:style w:type="paragraph" w:styleId="Ttol"><w:name w:val="Title"/></w:style><w:style w:type="paragraph" w:styleId="Meu"><w:name w:val="El meu estil"/><w:basedOn w:val="Ttol1"/></w:style><w:style w:type="paragraph" w:styleId="Nivell"><w:name w:val="nivell"/><w:pPr><w:outlineLvl w:val="2"/></w:pPr></w:style></w:styles>`;
    const out = text(extractOffice('docx', docx(p('Guia', 'Ttol') + p('Avaluació', 'Ttol1') + p('Derivat', 'Meu') + p('Tercer', 'Nivell') + p('Text'), styles), 2_000_000));
    expect(out).toBe('# Guia\n# Avaluació\n# Derivat\n### Tercer\nText');
  });
});

describe('PPTX', () => {
  it('reads <a:t> with attributes, detects show="false", and keeps numbering when a slide part is missing', () => {
    const P = 'xmlns:p="p" xmlns:a="a" xmlns:r="r"';
    const sld = (t: string, show = '') => `${X}<p:sld ${P}${show}><p:cSld><p:spTree><p:sp><p:txBody><a:p><a:r><a:t xml:space="preserve">${t}</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>`;
    const z = zip({
      'ppt/presentation.xml': `${X}<p:presentation ${P}><p:sldIdLst><p:sldId r:id="rId1"/><p:sldId r:id="rId2"/><p:sldId r:id="rId3"/></p:sldIdLst></p:presentation>`,
      'ppt/_rels/presentation.xml.rels': rels(['rId1', 'slide', 'slides/slide1.xml'], ['rId2', 'slide', 'slides/missing.xml'], ['rId3', 'slide', 'slides/slide3.xml']),
      'ppt/slides/slide1.xml': sld('One'),
      'ppt/slides/slide3.xml': sld('Three', ' show="false"'),
    });
    const units = extractOffice('pptx', z, 2_000_000);
    expect(units.map((u) => [u.kind, u.text, u.label])).toEqual([
      ['text', 'One', undefined],
      ['damaged', '', undefined],
      ['text', 'Three', 'hidden slide'],
    ]);
  });
});

describe('XLSX', () => {
  const S = 'xmlns="s" xmlns:r="r"';
  const book = (sheet: string, styles = '', extra: Record<string, string> = {}, sheets = '<sheet name="S" r:id="rId1"/>', relList: Array<[string, string, string]> = [['rId1', 'worksheet', 'worksheets/sheet1.xml']]) =>
    zip({
      'xl/workbook.xml': `${X}<workbook ${S}><sheets>${sheets}</sheets></workbook>`,
      'xl/_rels/workbook.xml.rels': rels(...relList),
      'xl/worksheets/sheet1.xml': `${X}<worksheet ${S}><sheetData>${sheet}</sheetData></worksheet>`,
      ...(styles ? { 'xl/styles.xml': `${X}<styleSheet ${S}>${styles}</styleSheet>` } : {}),
      ...extra,
    });

  it('self-closing rows do not swallow the next row; rows and cells without r follow on', () => {
    const units = extractOffice('xlsx', book('<row r="2" ht="30" customHeight="1"/><row r="3"><c r="A3"><v>3</v></c></row><row><c><v>a</v></c><c><v>b</v></c></row>'), 2_000_000);
    expect(units[0]!.text).toBe('| row | A | B |\n|---|---|---|\n| 3 | 3 |  |\n| 4 | a | b |');
  });

  it('dates, clock times and durations; out-of-range and empty values never break the workbook', () => {
    const styles = '<numFmts><numFmt numFmtId="170" formatCode="[h]:mm:ss"/><numFmt numFmtId="171" formatCode="hh:mm"/></numFmts><cellXfs><xf numFmtId="0"/><xf numFmtId="14"/><xf numFmtId="170"/><xf numFmtId="171"/><xf numFmtId="20"/></cellXfs>';
    const row = '<row r="1"><c r="A1" s="1"><v>46357</v></c><c r="B1" s="2"><v>1.5</v></c><c r="C1" s="3"><v>0.5</v></c><c r="D1" s="4"><v>0.75</v></c><c r="E1" s="1"><v>1E+20</v></c><c r="F1" s="1"><v></v></c></row>';
    expect(extractOffice('xlsx', book(row, styles), 2_000_000)[0]!.text).toContain('| 1 | 2026-12-01 | 36:00 | 12:00 | 18:00 | 1E+20 |');
  });

  it('a chart sheet and a missing sheet part keep their place', () => {
    const units = extractOffice(
      'xlsx',
      book('<row r="1"><c r="A1"><v>1</v></c></row>', '', {}, '<sheet name="Data" r:id="rId1"/><sheet name="Chart" r:id="rId2"/><sheet name="Gone" r:id="rId3"/>', [
        ['rId1', 'worksheet', 'worksheets/sheet1.xml'],
        ['rId2', 'chartsheet', 'chartsheets/sheet1.xml'],
        ['rId3', 'worksheet', 'worksheets/gone.xml'],
      ]),
      2_000_000,
    );
    expect(units.map((u) => [u.kind, u.label])).toEqual([
      ['text', '"Data"'],
      ['image_only', '"Chart" (chart sheet)'],
      ['damaged', '"Gone"'],
    ]);
  });
});

describe('text', () => {
  it('reads UTF-16 with a byte-order mark (Notepad "Unicode")', () => {
    const le = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('Matemàtiques', 'utf16le')]);
    expect(text(extractOffice('text', new Uint8Array(le), 2_000_000))).toBe('Matemàtiques');
  });

  it('long runs of spaces cost linear time end to end (no main-thread stall)', () => {
    const line = `${' '.repeat(3999)}x`;
    const started = Date.now();
    const units = extractOffice('text', new Uint8Array(Buffer.from(line.repeat(500))), 2_000_000);
    const trimmed = units.map((u) => u.text.split('\n').map((l) => l.trimEnd()).join('\n'));
    expect(trimmed.length).toBeGreaterThan(0);
    expect(Date.now() - started).toBeLessThan(2000);
  });

  it('kinds: extension first, then mimetype; legacy and images refused', () => {
    expect(docKind('a.m', 'application/octet-stream')).toBe('text');
    expect(docKind('notes', 'text/plain')).toBe('text');
    expect(docKind('x.XLSX', '')).toBe('xlsx');
    expect(() => docKind('a.doc', 'application/msword')).toThrow(/\.doc/);
    expect(() => docKind('a.png', 'image/png')).toThrow(/images/);
    expect(() => docKind('a.exe', 'application/octet-stream')).toThrow(/\.exe/);
  });
});

describe('PNG reader (slide pictures)', () => {
  it('decodes a PNG to the same RGBA, and refuses what it cannot or must not decode', () => {
    const rgba = stripes(37, 23);
    const png = new Uint8Array(makePng(37, 23, rgba));
    const img = decodePng(png, 1e6)!;
    expect([img.width, img.height]).toEqual([37, 23]);
    expect(Buffer.from(img.data).equals(Buffer.from(rgba))).toBe(true);
    expect(decodePng(png, 37 * 23 - 1)).toBeNull(); // over the pixel limit
    expect(decodePng(png.subarray(0, png.length - 30), 1e6)).toBeNull(); // cut short
    expect(isPng(new Uint8Array([0xff, 0xd8, 0xff]))).toBe(false);
    const zeroWidth = new Uint8Array(makePng(2, 2));
    zeroWidth.set([0, 0, 0, 0], 16); // IHDR width
    expect(decodePng(zeroWidth, 1e6)).toBeNull();
    // Review: 16-bit RGBA inflates to 8 bytes a pixel; refused before inflating, though within maxPixels.
    const deep = new Uint8Array(makePng(2, 2));
    new DataView(deep.buffer).setUint32(16, 5000);
    new DataView(deep.buffer).setUint32(20, 5000);
    deep[24] = 16;
    expect(decodePng(deep, 40e6)).toBeNull();
  });
});

describe('extraction worker memory', () => {
  it('stops a worker whose process memory grows past the limit (PDFium memory is outside the heap limit)', async () => {
    const { makePdf } = await import('./fixtures/make-pdf.js');
    const { extractPageImages, PdfReadError } = await import('../src/files/extract.js');
    // A text page that cannot be extracted (so it is drawn) with a small image carrying an 8000² soft mask.
    const bytes = new Uint8Array(makePdf([{ gapLines: 2, image: true }], { imageSize: [100, 100], smaskSide: 8000 }));
    const err = await extractPageImages('pdf', bytes, [1], [1], { growthMb: 16 }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(PdfReadError);
    expect((err as InstanceType<typeof PdfReadError>).reason).toBe('memory');
  });
});

describe('PDFium memory cap', () => {
  it("lowers a module's own memory maximum in place, so growing past it fails", async () => {
    const { capWasmMemory } = await import('../src/files/extract-worker.js');
    // A minimal module: one memory (min 1 page, max 32768 pages = 2 GB, as PDFium's), exported as "mem".
    const module = new Uint8Array([0, 0x61, 0x73, 0x6d, 1, 0, 0, 0, 5, 6, 1, 1, 1, 0x80, 0x80, 2, 7, 7, 1, 3, 0x6d, 0x65, 0x6d, 2, 0]);
    const capped = capWasmMemory(module, 8192)!;
    expect(capped).not.toBeNull();
    expect(capped.length).toBe(module.length);
    const { instance } = await WebAssembly.instantiate(capped);
    const mem = instance.exports.mem as WebAssembly.Memory;
    expect(() => mem.grow(8192)).toThrow(RangeError); // 1 + 8192 > 8192
    expect(mem.grow(8191)).toBe(1);
    // No maximum, or a minimum above the cap: not used (PDFium is then skipped, not run uncapped).
    expect(capWasmMemory(new Uint8Array([0, 0x61, 0x73, 0x6d, 1, 0, 0, 0, 5, 3, 1, 0, 1]), 8192)).toBeNull();
    expect(capWasmMemory(new Uint8Array([0, 0x61, 0x73, 0x6d, 1, 0, 0, 0, 5, 7, 1, 1, 0x80, 0x80, 1, 0x80, 0x80, 2]), 8192)).toBeNull(); // min 16384
  });

  it("caps the shipped pdfium.wasm (its layout is the one the patch expects)", async () => {
    const { readFileSync } = await import('node:fs');
    const { capWasmMemory } = await import('../src/files/extract-worker.js');
    const wasm = readFileSync(new URL('pdfium.wasm', import.meta.resolve('@hyzyla/pdfium')));
    const capped = capWasmMemory(wasm, 8192)!;
    expect(capped).not.toBeNull();
    expect(WebAssembly.validate(capped)).toBe(true);
    // Capping again to one page less still finds the field (it was rewritten, not dropped).
    expect(capWasmMemory(capped, 8191)).not.toBeNull();
  });
});
