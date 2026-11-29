import { strToU8, zipSync } from 'fflate';
import { crc32, deflateSync } from 'node:zlib';
import jpeg from 'jpeg-js';

/** Minimal real OOXML files for tests (invented content only). */
const xml = (body: string) => `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n${body}`;
const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006"';
const rel = (id: string, type: string, target: string) => `<Relationship Id="${id}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${type}" Target="${target}"/>`;
const rels = (...r: string[]) => xml(`<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${r.join('')}</Relationships>`);
const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

const para = (text: string, style?: string, list = false) =>
  `<w:p><w:pPr>${style ? `<w:pStyle w:val="${style}"/>` : ''}${list ? '<w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr>' : ''}</w:pPr><w:r><w:t xml:space="preserve">${esc(text)}</w:t></w:r></w:p>`;

export function makeDocx(opts: { filler?: number } = {}): Buffer {
  const body = [
    para('Course guide', 'Title'),
    para('1. Assessment', 'Heading1'),
    para('Two exams & one project.'),
    para('Exam 1: 40 %', undefined, true),
    para('Exam 2: 40 %', undefined, true),
    `<w:tbl><w:tr><w:tc>${para('Week')}</w:tc><w:tc>${para('Topic')}</w:tc></w:tr><w:tr><w:tc>${para('1')}</w:tc><w:tc>${para('Matrices | vectors')}</w:tc></w:tr></w:tbl>`,
    // A text box: Word stores it twice (Choice + Fallback); it must appear once.
    `<w:p><w:r><mc:AlternateContent><mc:Choice Requires="wps"><w:t>Boxed note</w:t></mc:Choice><mc:Fallback><w:t>Boxed note</w:t></mc:Fallback></mc:AlternateContent></w:r></w:p>`,
    para('Line one'),
    `<w:p><w:r><w:t>Tab</w:t><w:tab/><w:t>after</w:t><w:br/><w:t>new line</w:t></w:r></w:p>`,
    ...Array.from({ length: opts.filler ?? 0 }, (_, i) => para(`Filler paragraph ${i + 1}: ${'lorem ipsum '.repeat(8)}`)),
  ].join('');
  return Buffer.from(
    zipSync({
      '[Content_Types].xml': strToU8(xml('<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>')),
      'word/document.xml': strToU8(xml(`<w:document ${W}><w:body>${body}</w:body></w:document>`)),
    }),
  );
}

const P = 'xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';
const shape = (paras: string[], ph?: string) =>
  `<p:sp><p:nvSpPr><p:nvPr>${ph ? `<p:ph type="${ph}"/>` : ''}</p:nvPr></p:nvSpPr><p:txBody>${paras.map((t) => `<a:p><a:r><a:t>${esc(t)}</a:t></a:r></a:p>`).join('')}</p:txBody></p:sp>`;
const slide = (inner: string, show = true) => xml(`<p:sld ${P}${show ? '' : ' show="0"'}><p:cSld><p:spTree>${inner}</p:spTree></p:cSld></p:sld>`);

/** Slides are listed out of file order: presentation order must come from sldIdLst. */
export function makePptx(): Buffer {
  return Buffer.from(
    zipSync({
      'ppt/presentation.xml': strToU8(xml(`<p:presentation ${P}><p:sldIdLst><p:sldId id="256" r:id="rId3"/><p:sldId id="257" r:id="rId1"/><p:sldId id="258" r:id="rId2"/><p:sldId id="259" r:id="rId4"/></p:sldIdLst></p:presentation>`)),
      'ppt/_rels/presentation.xml.rels': strToU8(rels(rel('rId1', 'slide', 'slides/slide1.xml'), rel('rId2', 'slide', 'slides/slide2.xml'), rel('rId3', 'slide', 'slides/slide3.xml'), rel('rId4', 'slide', 'slides/slide4.xml'))),
      'ppt/slides/slide3.xml': strToU8(slide(shape(['Intro to linear maps'], 'title') + shape(['Kernel & image', 'Rank–nullity']))),
      'ppt/slides/_rels/slide3.xml.rels': strToU8(rels(rel('rId9', 'notesSlide', '../notesSlides/notesSlide1.xml'))),
      'ppt/notesSlides/notesSlide1.xml': strToU8(xml(`<p:notes ${P}><p:cSld><p:spTree>${shape(['Say hello first'], 'body')}${shape(['7'], 'sldNum')}</p:spTree></p:cSld></p:notes>`)),
      'ppt/slides/slide1.xml': strToU8(slide(shape(['Second slide'], 'title'))),
      'ppt/slides/slide2.xml': strToU8(slide('<p:pic><p:nvPicPr/></p:pic>')),
      'ppt/slides/slide4.xml': strToU8(slide(shape(['Backup slide']), false)),
    }),
  );
}

const S = 'xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';
const col = (i: number) => {
  let s = '';
  for (let n = i + 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s;
  return s;
};

export function makeXlsx(): Buffer {
  // Sheet 1: header + 450 rows; a date (built-in format 14), a custom date, a shared and an inline string, a boolean.
  const rows = [`<row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c><c r="C1" t="inlineStr"><is><t>Due</t></is></c><c r="D1" t="s"><v>2</v></c></row>`];
  for (let r = 2; r <= 451; r++) rows.push(`<row r="${r}"><c r="A${r}"><v>${r - 1}</v></c><c r="B${r}"><v>${(r % 10) + 0.5}</v></c><c r="C${r}" s="1"><v>46357</v></c><c r="D${r}" t="b"><v>${r % 2}</v></c></row>`);
  rows.push(`<row r="452"><c r="A452" s="2"><v>46357.5</v></c><c r="B452" t="s"><v>3</v></c></row>`);
  const wide = `<row r="1">${Array.from({ length: 35 }, (_, i) => `<c r="${col(i)}1"><v>${i}</v></c>`).join('')}</row>`;
  return Buffer.from(
    zipSync({
      'xl/workbook.xml': strToU8(xml(`<workbook ${S}><sheets><sheet name="Grades" sheetId="1" r:id="rId1"/><sheet name="Wide" sheetId="2" r:id="rId2"/><sheet name="Empty" sheetId="3" r:id="rId3"/><sheet name="Secret" sheetId="4" state="hidden" r:id="rId4"/></sheets></workbook>`)),
      'xl/_rels/workbook.xml.rels': strToU8(rels(rel('rId1', 'worksheet', 'worksheets/sheet1.xml'), rel('rId2', 'worksheet', 'worksheets/sheet2.xml'), rel('rId3', 'worksheet', 'worksheets/sheet3.xml'), rel('rId4', 'worksheet', '/xl/worksheets/sheet4.xml'))),
      'xl/sharedStrings.xml': strToU8(xml(`<sst ${S}><si><t>Student</t></si><si><r><t>Gr</t></r><r><t>ade</t></r></si><si><t>Passed</t></si><si><t>Pipe | inside</t></si></sst>`)),
      'xl/styles.xml': strToU8(xml(`<styleSheet ${S}><numFmts><numFmt numFmtId="164" formatCode="dd/mm/yyyy\\ hh:mm"/></numFmts><cellXfs><xf numFmtId="0"/><xf numFmtId="14"/><xf numFmtId="164"/></cellXfs></styleSheet>`)),
      'xl/worksheets/sheet1.xml': strToU8(xml(`<worksheet ${S}><sheetData>${rows.join('')}</sheetData></worksheet>`)),
      'xl/worksheets/sheet2.xml': strToU8(xml(`<worksheet ${S}><sheetData>${wide}</sheetData></worksheet>`)),
      'xl/worksheets/sheet3.xml': strToU8(xml(`<worksheet ${S}><sheetData/></worksheet>`)),
      'xl/worksheets/sheet4.xml': strToU8(xml(`<worksheet ${S}><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>hidden data</t></is></c></row></sheetData></worksheet>`)),
    }),
  );
}

export function makeZip(): Buffer {
  return Buffer.from(zipSync({ 'docs/readme.txt': strToU8('hello'), 'docs/': new Uint8Array(0), 'data.csv': strToU8('a,b\n1,2\n') }));
}

/** An honest zip bomb: one entry that declares 60 MB of zeros (over the 50 MB per-entry cap). */
export function makeBombDocx(): Buffer {
  return Buffer.from(zipSync({ 'word/document.xml': new Uint8Array(60 * 1_048_576) }, { level: 9 }));
}

/** A stripe pattern ("photo of the board"), as RGBA. */
export function stripes(w: number, h: number): Uint8Array {
  const px = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) px.fill(((x >> 3) + (y >> 3)) % 2 ? 230 : 20, (y * w + x) * 4, (y * w + x) * 4 + 3), (px[(y * w + x) * 4 + 3] = 255);
  return px;
}

/** A minimal PNG (8-bit RGBA, no filtering). */
export function makePng(w: number, h: number, rgba = stripes(w, h)): Buffer {
  const chunk = (type: string, data: Buffer) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type, 'latin1'), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(td));
    return Buffer.concat([len, td, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr.set([8, 6, 0, 0, 0], 8);
  const raw = Buffer.alloc(h * (1 + w * 4));
  for (let y = 0; y < h; y++) raw.set(rgba.subarray(y * w * 4, (y + 1) * w * 4), y * (1 + w * 4) + 1);
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

const pic = (rId: string, cx: number, cy: number) =>
  // cNvPr with an extension list, as PowerPoint 2016+ writes it: its <a:ext> has no size.
  `<p:pic><p:nvPicPr><p:cNvPr id="4" name="Picture"><a:extLst><a:ext uri="{FF2B5EF4-FFF2-40B4-BE49-F238E27FC236}"/></a:extLst></p:cNvPr></p:nvPicPr><p:blipFill><a:blip r:embed="${rId}"/></p:blipFill><p:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm></p:spPr></p:pic>`;

/**
 * Slides of pictures only: 1 a small logo and a large PNG photo, 2 a JPEG, 3 an EMF drawing (not
 * decoded), 4 text, 5 another PNG.
 */
export function makePicturePptx(): Buffer {
  const slides = [
    { body: pic('rId1', 500, 500) + pic('rId2', 6000, 4000), rels: [rel('rId1', 'image', '../media/logo.png'), rel('rId2', 'image', '../media/photo.png')] },
    { body: pic('rId1', 6000, 4000), rels: [rel('rId1', 'image', '../media/board.jpeg')] },
    { body: pic('rId1', 6000, 4000), rels: [rel('rId1', 'image', '../media/drawing.emf')] },
    { body: shape(['Summary']), rels: [] },
    { body: pic('rId1', 6000, 4000), rels: [rel('rId1', 'image', '../media/photo2.png')] },
  ];
  const files: Record<string, Uint8Array> = {
    'ppt/presentation.xml': strToU8(xml(`<p:presentation ${P}><p:sldIdLst>${slides.map((_, i) => `<p:sldId id="${256 + i}" r:id="rId${i + 1}"/>`).join('')}</p:sldIdLst></p:presentation>`)),
    'ppt/_rels/presentation.xml.rels': strToU8(rels(...slides.map((_, i) => rel(`rId${i + 1}`, 'slide', `slides/slide${i + 1}.xml`)))),
    'ppt/media/logo.png': makePng(400, 300, new Uint8Array(400 * 300 * 4).fill(255)),
    'ppt/media/photo.png': makePng(600, 400),
    'ppt/media/photo2.png': makePng(640, 480),
    'ppt/media/board.jpeg': jpeg.encode({ data: stripes(800, 600), width: 800, height: 600 }, 90).data,
    'ppt/media/drawing.emf': new Uint8Array([1, 0, 0, 0]),
  };
  slides.forEach((s, i) => {
    files[`ppt/slides/slide${i + 1}.xml`] = strToU8(slide(s.body));
    files[`ppt/slides/_rels/slide${i + 1}.xml.rels`] = strToU8(rels(...s.rels));
  });
  return Buffer.from(zipSync(files));
}
