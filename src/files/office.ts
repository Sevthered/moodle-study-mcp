/**
 * DOCX, PPTX, XLSX, ZIP listings and plain text → units of text, inside the extraction worker.
 * Self-contained (only `fflate` and node:), like the worker, so it also runs from source in tests.
 *
 * Zip safety: only the entries we need are inflated; each must declare ≤ 50 MB, all together
 * ≤ 200 MB, and the archive may hold ≤ 10,000 entries. fflate inflates into a buffer of the
 * declared size, so an entry that lies about its size is cut there, never grown (measured: a
 * 300 MB bomb declaring 1,000 bytes gave 1,000 bytes and +4 MB RSS).
 */
import { unzipSync } from 'fflate';
import path from 'node:path';

export type OfficeKind = 'docx' | 'pptx' | 'xlsx' | 'zip' | 'text';

export interface Unit {
  text: string;
  kind: 'text' | 'image_only' | 'blank' | 'not_extracted' | 'damaged';
  /** Shown in the unit's marker, e.g. a sheet name and row range. */
  label?: string;
  cut: boolean;
}

export class OfficeError extends Error {
  readonly reason: 'invalid' | 'too_big' | 'binary';
  constructor(reason: OfficeError['reason'], message: string) {
    super(message);
    this.reason = reason;
    this.name = 'OfficeError';
  }
}

const ENTRY_MAX = 50 * 1_048_576;
const TOTAL_MAX = 100 * 1_048_576;
const ENTRIES_MAX = 10_000;
/** DOCX and text are cut into sections of about this many characters, at line boundaries. */
const SECTION = 4_000;
const SHEET_ROWS = 200;
const SHEET_COLS = 30;
const PART_CHARS = 20_000;

// ---- zip -------------------------------------------------------------------------------------

interface ZipEntry {
  name: string;
  size: number;
}

function listZip(bytes: Uint8Array): ZipEntry[] {
  const list: ZipEntry[] = [];
  try {
    unzipSync(bytes, {
      filter: (f) => {
        if (list.length >= ENTRIES_MAX) throw new OfficeError('too_big', 'too many entries');
        list.push({ name: f.name, size: f.originalSize });
        return false;
      },
    });
  } catch (err) {
    if (err instanceof OfficeError) throw err;
    throw new OfficeError('invalid', 'not a zip');
  }
  return list;
}

/** Inflates only the named entries, within the declared-size caps. Missing names are absent. */
function readEntries(bytes: Uint8Array, want: (name: string) => boolean): Map<string, string> {
  const out = new Map<string, string>();
  const utf8 = new TextDecoder('utf-8');
  for (const [name, data] of readBinary(bytes, want)) out.set(name, utf8.decode(data));
  return out;
}

/** readEntries, without decoding: the entries' bytes. */
function readBinary(bytes: Uint8Array, want: (name: string) => boolean): Map<string, Uint8Array> {
  let total = 0;
  let count = 0;
  let files: Record<string, Uint8Array>;
  try {
    files = unzipSync(bytes, {
      filter: (f) => {
        if (++count > ENTRIES_MAX) throw new OfficeError('too_big', 'too many entries');
        if (!want(f.name)) return false;
        // A stored entry is copied at its compressed size, so both sizes count; a stored entry whose
        // sizes differ is malformed (and is how many entries can share one huge payload).
        if (f.compression === 0 && f.size !== f.originalSize) throw new OfficeError('invalid', 'stored entry with two sizes');
        const size = Math.max(f.size, f.originalSize);
        if (size > ENTRY_MAX || (total += size) > TOTAL_MAX) throw new OfficeError('too_big', 'entry too large');
        return true;
      },
    });
  } catch (err) {
    if (err instanceof OfficeError) throw err;
    throw new OfficeError('invalid', 'not a zip');
  }
  return new Map(Object.entries(files));
}

// ---- xml helpers -----------------------------------------------------------------------------

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

function decode(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
    if (e[0] === '#') {
      const code = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : m;
    }
    return ENTITIES[e.toLowerCase()] ?? m;
  });
}

function attr(tag: string, name: string): string | null {
  const m = new RegExp(`\\s${name}="([^"]*)"`).exec(tag);
  return m ? decode(m[1]!) : null;
}

/** Relationship id → target path (resolved against the part's folder). */
function rels(xml: string | undefined, partDir: string): Map<string, { target: string; type: string }> {
  const out = new Map<string, { target: string; type: string }>();
  for (const m of (xml ?? '').matchAll(/<Relationship\b[^>]*>/g)) {
    const id = attr(m[0], 'Id');
    const target = attr(m[0], 'Target');
    if (!id || !target || attr(m[0], 'TargetMode') === 'External') continue;
    const resolved = target.startsWith('/') ? target.slice(1) : path.posix.normalize(path.posix.join(partDir, target));
    out.set(id, { target: resolved, type: attr(m[0], 'Type') ?? '' });
  }
  return out;
}

const relsPath = (part: string) => path.posix.join(path.posix.dirname(part), '_rels', `${path.posix.basename(part)}.rels`);

// ---- sections (DOCX, text) -------------------------------------------------------------------

function sections(text: string, maxChars: number): Unit[] {
  const units: Unit[] = [];
  let total = 0;
  let buf: string[] = [];
  let size = 0;
  const flush = () => {
    if (!buf.length) return;
    units.push({ text: buf.join('\n'), kind: 'text', cut: false });
    buf = [];
    size = 0;
  };
  for (const raw of text.split('\n')) {
    // A very long line (minified file, no breaks) is cut into section-sized pieces.
    for (let i = 0; i < Math.max(1, raw.length); i += SECTION) {
      const line = raw.slice(i, i + SECTION);
      if (total + line.length > maxChars) {
        buf.push(line.slice(0, Math.max(0, maxChars - total)));
        flush();
        units[units.length - 1]!.cut = true;
        return units;
      }
      if (size + line.length > SECTION && size > 0) flush();
      buf.push(line);
      size += line.length + 1;
      total += line.length + 1;
    }
  }
  flush();
  return units.length ? units : [{ text: '', kind: 'blank', cut: false }];
}

// ---- DOCX ------------------------------------------------------------------------------------

/** Heading level (1-6, 0 = none) per paragraph style id, from styles.xml: built-in style names are
 * English ("heading 1", "Title") whatever the Word language; ids are localised ("Ttol1"). */
function headingStyles(stylesXml: string | undefined): (styleId: string) => number {
  const byId = new Map<string, { name: string; basedOn: string | null; outline: number | null }>();
  for (const m of (stylesXml ?? '').matchAll(/<w:style\b([^>]*)>([\s\S]*?)<\/w:style>/g)) {
    const id = attr(` ${m[1]}`, 'w:styleId');
    if (!id) continue;
    const name = /<w:name\b[^>]*w:val="([^"]*)"/.exec(m[2]!)?.[1] ?? '';
    const basedOn = /<w:basedOn\b[^>]*w:val="([^"]*)"/.exec(m[2]!)?.[1] ?? null;
    const outline = /<w:outlineLvl\b[^>]*w:val="(\d)"/.exec(m[2]!)?.[1];
    byId.set(id, { name: name.toLowerCase(), basedOn, outline: outline === undefined ? null : Number(outline) });
  }
  return (styleId: string) => {
    let id: string | null = styleId;
    for (let depth = 0; id && depth < 6; depth++) {
      const st = byId.get(id);
      if (!st) break;
      const h = /^heading (\d)$/.exec(st.name)?.[1];
      if (h) return Math.min(6, Number(h));
      if (st.name === 'title') return 1;
      if (st.outline !== null && st.outline < 9) return Math.min(6, st.outline + 1);
      id = st.basedOn;
    }
    // No styles part: fall back to the usual ids (English, Spanish, Catalan).
    const m = /^(?:heading|t[ií]?tulo|t[ií]?tol)\s*(\d)$/i.exec(styleId.replace(/[-_ ]/g, ''));
    if (m) return Math.min(6, Number(m[1]));
    return /^(title|t[ií]?tulo|t[ií]?tol)$/i.test(styleId) ? 1 : 0;
  };
}

/** Removes the fallback copy of text boxes (innermost first, so nested ones are handled). */
function dropFallbacks(xml: string): string {
  let prev: string;
  do {
    prev = xml;
    xml = xml.replace(/<mc:Fallback\b[^>]*>(?:(?!<mc:Fallback\b)[\s\S])*?<\/mc:Fallback>/g, '');
  } while (xml !== prev);
  return xml;
}

function docx(bytes: Uint8Array, maxChars: number): Unit[] {
  const parts = readEntries(bytes, (n) => n === 'word/document.xml' || n === 'word/styles.xml');
  const doc = parts.get('word/document.xml');
  if (doc === undefined) throw new OfficeError('invalid', 'no document part');
  const level = headingStyles(parts.get('word/styles.xml'));
  const xml = dropFallbacks(doc);

  const lines: string[] = [];
  // Stacks: a text box opens paragraphs inside a paragraph, and tables nest in table cells.
  interface Para {
    text: string;
    style: string;
    list: boolean;
    outline: number | null;
  }
  const paras: Para[] = [];
  let para: Para | null = null;
  const cells: string[][] = [];
  const rows: string[][] = [];
  const tables: number[] = []; // rows emitted per open table
  let inText = false;
  const emit = (line: string) => {
    if (cells.length) cells[cells.length - 1]!.push(line);
    else lines.push(line);
  };
  for (const m of xml.matchAll(/<(\/?)(w:p|w:t|w:tab|w:br|w:cr|w:pStyle|w:numPr|w:outlineLvl|w:tc|w:tr|w:tbl)\b([^>]*?)(\/?)>|([^<]+)/g)) {
    const [, close, tag, attrs, selfClose, text] = m;
    if (text !== undefined) {
      if (inText && para) para.text += decode(text);
      continue;
    }
    const open = !close;
    switch (tag) {
      case 'w:t':
        inText = open && !selfClose;
        break;
      case 'w:tab':
        if (open && para) para.text += '\t';
        break;
      case 'w:br':
      case 'w:cr':
        if (open && para) para.text += '\n';
        break;
      case 'w:pStyle':
        if (para) para.style = attr(` ${attrs}`, 'w:val') ?? '';
        break;
      case 'w:numPr':
        if (open && para) para.list = true;
        break;
      case 'w:outlineLvl':
        if (para) para.outline = Number(attr(` ${attrs}`, 'w:val') ?? 9);
        break;
      case 'w:p':
        if (open && !selfClose) {
          if (para) {
            // A paragraph inside a paragraph (text box): the outer text so far comes first.
            if (para.text.trim()) emit(para.text.trim());
            para.text = '';
            paras.push(para);
          }
          para = { text: '', style: '', list: false, outline: null };
        } else if (close && para) {
          let line = para.text.trim();
          const h = para.outline !== null && para.outline < 9 ? Math.min(6, para.outline + 1) : level(para.style);
          if (line && h) line = `${'#'.repeat(h)} ${line}`;
          else if (line && para.list) line = `- ${line}`;
          emit(line);
          para = paras.pop() ?? null;
        }
        break;
      case 'w:tbl':
        if (open && !selfClose) tables.push(0);
        else if (close) tables.pop();
        break;
      case 'w:tr':
        if (open && !selfClose) rows.push([]);
        else if (close) {
          const row = rows.pop() ?? [];
          emit(`| ${row.join(' | ')} |`);
          // A separator after a top-level table's first row makes it a valid Markdown table.
          if (tables.length && tables[tables.length - 1]!++ === 0 && !cells.length) emit(`|${'---|'.repeat(Math.max(1, row.length))}`);
        }
        break;
      case 'w:tc':
        if (open && !selfClose) cells.push([]);
        else if (close) {
          const cell = cells.pop() ?? [];
          rows[rows.length - 1]?.push(cell.filter(Boolean).join(' ').replace(/\|/g, '\\|'));
        }
        break;
    }
  }
  return sections(lines.join('\n').replace(/\n{3,}/g, '\n\n').trim(), maxChars);
}

// ---- PPTX ------------------------------------------------------------------------------------

function slideText(xml: string, skipPlaceholders: RegExp | null): string {
  const out: string[] = [];
  for (const sp of xml.matchAll(/<p:sp\b[\s\S]*?<\/p:sp>|<p:graphicFrame\b[\s\S]*?<\/p:graphicFrame>/g)) {
    if (skipPlaceholders && skipPlaceholders.test(sp[0])) continue;
    for (const p of sp[0].matchAll(/<a:p\b[\s\S]*?<\/a:p>/g)) {
      const line = [...p[0].matchAll(/<a:t\b[^>]*>([^<]*)<\/a:t>|<a:br\b/g)].map((t) => (t[1] !== undefined ? decode(t[1]) : '\n')).join('');
      if (line.trim()) out.push(line.trim());
    }
  }
  return out.join('\n');
}

/** The presentation's parts and its slides' part names in presentation order (null: missing). */
function slideParts(bytes: Uint8Array): { parts: Map<string, string>; slides: Array<string | null> } {
  const parts = readEntries(bytes, (n) => n === 'ppt/presentation.xml' || n.endsWith('.rels') || /^ppt\/(slides|notesSlides)\/[^/]+\.xml$/.test(n));
  const pres = parts.get('ppt/presentation.xml');
  if (pres === undefined) throw new OfficeError('invalid', 'no presentation part');
  const presRels = rels(parts.get('ppt/_rels/presentation.xml.rels'), 'ppt');
  const slides = [...pres.matchAll(/<p:sldId\b[^>]*>/g)].map((m) => {
    const target = presRels.get(attr(m[0], 'r:id') ?? '')?.target;
    return target && parts.has(target) ? target : null;
  });
  return { parts, slides };
}

function pptx(bytes: Uint8Array, maxChars: number): Unit[] {
  const { parts, slides } = slideParts(bytes);
  const units: Unit[] = [];
  let total = 0;
  for (const target of slides) {
    const xml = target ? parts.get(target) : undefined;
    if (!target || xml === undefined) {
      // Keep the numbering: slide N here is slide N in PowerPoint.
      units.push({ text: '', kind: 'damaged', cut: false });
      continue;
    }
    if (total >= maxChars) {
      units.push({ text: '', kind: 'not_extracted', cut: false });
      continue;
    }
    const hidden = /<p:sld\b[^>]*\sshow="(0|false)"/.test(xml);
    let text = slideText(xml, null);
    const notesTarget = [...rels(parts.get(relsPath(target)), path.posix.dirname(target)).values()].find((r) => r.type.endsWith('/notesSlide'))?.target;
    const notesXml = notesTarget ? parts.get(notesTarget) : undefined;
    const notes = notesXml ? slideText(notesXml, /<p:ph\b[^>]*type="(sldNum|sldImg|dt|ftr|hdr)"/) : '';
    if (notes) text += `${text ? '\n\n' : ''}Speaker notes:\n${notes}`;
    const cut = total + text.length > maxChars;
    if (cut) text = text.slice(0, maxChars - total);
    total += text.length;
    const kind = text ? 'text' : /<p:pic\b/.test(xml) ? 'image_only' : 'blank';
    units.push({ text, kind, label: hidden ? 'hidden slide' : undefined, cut });
  }
  return units;
}

/** Picture files read_file can turn into an image, by extension (the worker checks their first bytes). */
const PICTURE = /\.(png|jpe?g)$/i;

/**
 * Each listed slide's largest picture (by its size on the slide), as the file's bytes: PNG or JPEG
 * only (EMF, WMF, GIF, TIFF and SVG are not decoded). Null for a slide without one.
 */
export function slidePictures(bytes: Uint8Array, numbers: number[]): Map<number, Uint8Array | null> {
  const { parts, slides } = slideParts(bytes);
  const chosen = new Map<number, string>();
  for (const n of numbers) {
    const target = slides[n - 1];
    const xml = target ? parts.get(target) : undefined;
    if (!target || xml === undefined) continue;
    const slideRels = rels(parts.get(relsPath(target)), path.posix.dirname(target));
    let best: { media: string; area: number } | null = null;
    for (const pic of xml.matchAll(/<p:pic\b[\s\S]*?<\/p:pic>/g)) {
      const blip = /<a:blip\b[^>]*>/.exec(pic[0]);
      const media = blip ? slideRels.get(attr(blip[0], 'r:embed') ?? '')?.target : undefined;
      if (!media || !PICTURE.test(media)) continue;
      // The size on the slide is the extent in the shape's transform; an earlier <a:ext> may be an
      // extension list entry (PowerPoint 2016+ writes one in cNvPr) with no size.
      const ext = /<a:xfrm\b[\s\S]*?<a:ext\b[^>]*>/.exec(pic[0]);
      const area = ext ? Number(attr(ext[0], 'cx') ?? 0) * Number(attr(ext[0], 'cy') ?? 0) : 0;
      if (!best || area > best.area) best = { media, area };
    }
    if (best) chosen.set(n, best.media);
  }
  const wanted = new Set(chosen.values());
  const media = wanted.size ? readBinary(bytes, (name) => wanted.has(name)) : new Map<string, Uint8Array>();
  return new Map(numbers.map((n) => [n, media.get(chosen.get(n) ?? '') ?? null]));
}

// ---- XLSX ------------------------------------------------------------------------------------

/** How a date-styled number is shown: a date (with time when it has one), a clock time, or a duration. */
type DateStyle = 'date' | 'time' | 'duration' | null;
const BUILTIN_DATE_STYLES: Record<number, DateStyle> = { 14: 'date', 15: 'date', 16: 'date', 17: 'date', 22: 'date', 18: 'time', 19: 'time', 20: 'time', 21: 'time', 45: 'time', 47: 'time', 46: 'duration' };

function dateStyle(code: string): DateStyle {
  if (/\[(h+|m+|s+)\]/i.test(code)) return 'duration';
  const bare = code.replace(/"[^"]*"|\[[^\]]*\]|\\./g, '');
  if (/^[#0.,%\s]*$/.test(bare) || /^general$/i.test(bare.trim())) return null;
  if (/[dy]|m{3,}/i.test(bare)) return 'date';
  if (/h|s/i.test(bare)) return 'time';
  return null;
}

function colIndex(ref: string): number {
  let n = 0;
  for (const ch of ref.replace(/\d+$/, '')) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
}

function colName(i: number): string {
  let s = '';
  for (let n = i + 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s;
  return s;
}

const pad = (n: number) => String(n).padStart(2, '0');

/** Excel serial → ISO date / clock time / duration; out-of-range values stay numbers. */
function excelDate(serial: number, date1904: boolean, style: Exclude<DateStyle, null>, raw: string): string {
  if (style === 'duration' || style === 'time') {
    if (serial < 0 || serial > 1e7) return raw;
    const secs = Math.round(serial * 86_400);
    const h = style === 'duration' ? Math.floor(secs / 3600) : Math.floor(secs / 3600) % 24;
    const m = Math.floor((secs % 3600) / 60);
    const sec = secs % 60;
    return `${style === 'duration' ? h : pad(h)}:${pad(m)}${sec ? `:${pad(sec)}` : ''}`;
  }
  // 1 to 2958465 is 1900-01-01 to 9999-12-31 in Excel.
  if (serial < 1 || serial > 2_958_465) return raw;
  const iso = new Date(Math.round((serial - (date1904 ? -1462 : 25569)) * 86_400_000)).toISOString();
  return Math.abs(serial % 1) < 1e-9 ? iso.slice(0, 10) : iso.slice(0, 16).replace('T', ' ');
}

function xlsx(bytes: Uint8Array, maxChars: number): Unit[] {
  const parts = readEntries(bytes, (n) => n === 'xl/workbook.xml' || n === 'xl/sharedStrings.xml' || n === 'xl/styles.xml' || n === 'xl/_rels/workbook.xml.rels' || /^xl\/worksheets\/[^/]+\.xml$/.test(n));
  const wb = parts.get('xl/workbook.xml');
  if (wb === undefined) throw new OfficeError('invalid', 'no workbook part');
  const date1904 = /<workbookPr\b[^>]*date1904="(1|true)"/.test(wb);
  const wbRels = rels(parts.get('xl/_rels/workbook.xml.rels'), 'xl');

  const shared = [...(parts.get('xl/sharedStrings.xml') ?? '').matchAll(/<si>([\s\S]*?)<\/si>/g)].map((si) =>
    [...si[1]!.replace(/<rPh\b[\s\S]*?<\/rPh>/g, '').matchAll(/<t\b[^>]*>([^<]*)<\/t>/g)].map((t) => decode(t[1]!)).join(''),
  );
  const styles = parts.get('xl/styles.xml') ?? '';
  const customFormats = new Map<number, string>();
  for (const m of styles.matchAll(/<numFmt\b[^>]*>/g)) customFormats.set(Number(attr(m[0], 'numFmtId')), attr(m[0], 'formatCode') ?? '');
  const cellXfs = /<cellXfs\b[^>]*>([\s\S]*?)<\/cellXfs>/.exec(styles)?.[1] ?? '';
  const styleOf: DateStyle[] = [...cellXfs.matchAll(/<xf\b[^>]*>/g)].map((m) => {
    const id = Number(attr(m[0], 'numFmtId') ?? 0);
    return BUILTIN_DATE_STYLES[id] ?? (customFormats.has(id) ? dateStyle(customFormats.get(id)!) : null);
  });

  const units: Unit[] = [];
  let total = 0;
  for (const m of wb.matchAll(/<sheet\b[^>]*>/g)) {
    const name = attr(m[0], 'name') ?? 'Sheet';
    const hidden = /state="(hidden|veryHidden)"/.test(m[0]);
    const label = `"${name}"${hidden ? ' (hidden sheet)' : ''}`;
    const rel = wbRels.get(attr(m[0], 'r:id') ?? '');
    const xml = rel ? parts.get(rel.target) : undefined;
    if (xml === undefined) {
      // Keep one part per sheet in order: a chart sheet has no cells, a missing part is damaged.
      const chart = rel?.type.endsWith('/chartsheet');
      units.push({ text: '', kind: chart ? 'image_only' : 'damaged', label: chart ? `${label} (chart sheet)` : label, cut: false });
      continue;
    }
    const rows: Array<{ r: number; cells: Map<number, string> }> = [];
    let maxCol = -1;
    let lastRow = 0;
    // A row may be self-closing (an empty styled row), and r is optional on rows and cells.
    for (const row of xml.matchAll(/<row\b([^>]*?)(?:\/>|>([\s\S]*?)<\/row>)/g)) {
      const r = Number(attr(` ${row[1]}`, 'r') ?? lastRow + 1);
      lastRow = r;
      const cells = new Map<number, string>();
      let lastCol = -1;
      for (const c of (row[2] ?? '').matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
        const a = ` ${c[1]}`;
        const ref = attr(a, 'r');
        const col = ref ? colIndex(ref) : lastCol + 1;
        lastCol = col;
        const t = attr(a, 't');
        const inner = c[2] ?? '';
        const v = /<v>([^<]*)<\/v>/.exec(inner)?.[1];
        let value = '';
        if (t === 's') value = shared[Number(v)] ?? '';
        else if (t === 'inlineStr') value = [...inner.matchAll(/<t\b[^>]*>([^<]*)<\/t>/g)].map((x) => decode(x[1]!)).join('');
        else if (t === 'b') value = v === '1' ? 'TRUE' : v === '0' ? 'FALSE' : '';
        else if (v !== undefined && v !== '') {
          value = decode(v);
          const n = Number(value);
          const ds = styleOf[Number(attr(a, 's') ?? 0)];
          if ((t === null || t === 'n') && Number.isFinite(n) && ds) value = excelDate(n, date1904, ds, value);
        }
        if (value === '') continue;
        cells.set(col, value.replace(/\r?\n/g, ' ').replace(/\|/g, '\\|'));
        maxCol = Math.max(maxCol, col);
      }
      if (cells.size) rows.push({ r, cells });
    }
    if (!rows.length) {
      units.push({ text: '', kind: 'blank', label, cut: false });
      continue;
    }
    const cols = Math.min(maxCol + 1, SHEET_COLS);
    const colNote = maxCol + 1 > SHEET_COLS ? ` (columns ${colName(SHEET_COLS)}–${colName(maxCol)} not shown)` : '';
    const head = `| row | ${Array.from({ length: cols }, (_, k) => colName(k)).join(' | ')} |\n|---|${'---|'.repeat(cols)}`;
    const line = (r: (typeof rows)[number]) => `| ${r.r} | ${Array.from({ length: cols }, (_, k) => r.cells.get(k) ?? '').join(' | ')} |`;
    // A part ends at 200 rows or about 20,000 characters, so a wide sheet still fits one call.
    for (let i = 0; i < rows.length; ) {
      if (total >= maxChars) {
        units.push({ text: '', kind: 'not_extracted', label, cut: false });
        break;
      }
      const lines = [head];
      let size = head.length;
      const first = i;
      while (i < rows.length && i - first < SHEET_ROWS && (i === first || size < PART_CHARS)) {
        const l = line(rows[i]!);
        lines.push(l);
        size += l.length + 1;
        i++;
      }
      let text = lines.join('\n');
      const cut = total + text.length > maxChars;
      if (cut) {
        const at = text.lastIndexOf('\n', maxChars - total);
        text = text.slice(0, at > 0 ? at : maxChars - total);
      }
      total += text.length;
      const whole = first === 0 && i === rows.length;
      const range = whole ? '' : `, rows ${rows[first]!.r}\u2013${rows[i - 1]!.r} of ${rows.at(-1)!.r}`;
      units.push({ text, kind: 'text', label: `${label}${range}${colNote}`, cut });
      if (cut) break;
    }
  }
  return units;
}

// ---- plain text ------------------------------------------------------------------------------

function plainText(bytes: Uint8Array, maxChars: number): Unit[] {
  let text: string;
  // Notepad's "Unicode" is UTF-16 with a byte-order mark: zero bytes there are not binary.
  if (bytes[0] === 0xff && bytes[1] === 0xfe) text = new TextDecoder('utf-16le').decode(bytes);
  else if (bytes[0] === 0xfe && bytes[1] === 0xff) text = new TextDecoder('utf-16be').decode(bytes);
  else {
    if (bytes.subarray(0, 8192).includes(0)) throw new OfficeError('binary', 'binary data');
    try {
      text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    } catch {
      // Older Catalan/Spanish files are often Windows-1252.
      text = new TextDecoder('windows-1252').decode(bytes);
    }
  }
  return sections(text.replace(/^\ufeff/, '').replace(/\r\n?/g, '\n'), maxChars);
}

function zipListing(bytes: Uint8Array, maxChars: number): Unit[] {
  const entries = listZip(bytes)
    .filter((e) => !e.name.endsWith('/'))
    .map((e) => ({ ...e, name: e.name.length > 300 ? `${e.name.slice(0, 300)}\u2026` : e.name }));
  const size = (n: number) => (n >= 1_048_576 ? `${(n / 1_048_576).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);
  const shown = entries.slice(0, 500);
  const lines = [
    `ZIP archive with ${entries.length} file(s). read_file does not open files inside an archive; download_file saves the archive.`,
    '',
    ...shown.map((e) => `- ${e.name} (${size(e.size)})`),
  ];
  if (entries.length > shown.length) lines.push(`- \u2026 and ${entries.length - shown.length} more`);
  const text = lines.join('\n');
  return [{ text: text.slice(0, maxChars), kind: 'text', cut: text.length > maxChars }];
}

export function extractOffice(kind: OfficeKind, bytes: Uint8Array, maxChars: number): Unit[] {
  switch (kind) {
    case 'docx':
      return docx(bytes, maxChars);
    case 'pptx':
      return pptx(bytes, maxChars);
    case 'xlsx':
      return xlsx(bytes, maxChars);
    case 'zip':
      return zipListing(bytes, maxChars);
    case 'text':
      return plainText(bytes, maxChars);
  }
}
