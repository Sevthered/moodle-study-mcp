/**
 * Turns a read document (one entry per page) into one text block for read_file: a header line
 * with the window, the size and the exact next call, then every page in the window with a marker —
 * pages without text are never skipped silently.
 */
import type { PageKind } from './extract.js';
import { ReasonError } from '../errors.js';

export interface ReadPage {
  text: string;
  kind: PageKind;
  garbled: boolean;
  /** Text cut at the file's character cap. */
  cut?: boolean;
  /** Shown in the marker (sheet name and rows, hidden slide). */
  label?: string;
}

/**
 * Characters per read_file window. The default stays inline in every client measured (Claude Code
 * turned a 60k-character result into a file the model could not read; 40k was inline); the max
 * stays under Claude Desktop's inline limit (90k–120k characters, S0). See D21.
 */
export const READ_CHARS = { default: 40_000, max: 80_000, min: 2_000 } as const;

/** What one unit of a document is called: PDF pages, slides, spreadsheet parts, text sections. */
export interface UnitName {
  one: string;
  many: string;
}
export const PAGE: UnitName = { one: 'page', many: 'pages' };

export interface WindowRequest {
  /** "7" or "7-12" (1-based, inclusive); default: from page 1 to the end. */
  pages?: string;
  /** Character offset inside the first page, only as a previous call gave it. */
  offset?: number;
  maxChars: number;
  /** Pages to attach as images (image-only, or text that cannot be extracted); the window ends before one more (0 = none). */
  maxImages?: number;
  /** Image pages already tried: whether each one's image is attached. Only attached ones count toward maxImages. */
  imageStatus?: Map<number, ImageStatus>;
  /** No more images will be made: an image page not yet tried ends the window. */
  final?: boolean;
}

/** Each status reads the same length in a marker, so the re-render keeps the first window. */
/** `blank`: the page was drawn and nothing is on it (its marker becomes "blank", which is shorter). */
export type ImageStatus = 'attached' | 'none' | 'too_large' | 'blank';
const STATUS_TEXT: Record<ImageStatus, string> = {
  attached: '; its image is attached',
  none: '; no usable image in it',
  too_large: '; image too big to send',
  blank: '', // the marker is replaced by "blank"
};

export interface Window {
  text: string;
  /** Image-only pages in the window that are attached or still to try (at most maxImages). */
  imagePages: number[];
}

/** How the next call is written for the model; filled in by the tool. */
export type NextCall = (args: { pages: string; offset?: number }) => string;

export function parsePages(spec: string | undefined, total: number, unit: UnitName = PAGE): { from: number; to: number } {
  if (spec === undefined || spec.trim() === '') return { from: 1, to: total };
  const m = /^\s*(\d+)\s*(?:[-–]\s*(\d+)?\s*)?$/.exec(spec);
  if (!m) throw new ReasonError('bad-pages', `pages must look like "7" or "7-12", got "${spec}".`);
  const from = Number(m[1]);
  const to = m[2] !== undefined ? Number(m[2]) : spec.includes('-') || spec.includes('–') ? total : from;
  if (from < 1 || to < from) throw new ReasonError('bad-page-range', `pages "${spec}" is not a valid range.`);
  if (from > total) throw new ReasonError('page-out-of-range', `The file has ${total} ${total === 1 ? unit.one : unit.many}; ${unit.one} ${from} does not exist.`);
  return { from, to: Math.min(to, total) };
}

function marker(n: number, p: ReadPage, continuedFrom: number, unit: UnitName, image?: ImageStatus): string {
  const id = `${unit.one} ${n}${p.label ? `: ${p.label}` : ''}`;
  if (continuedFrom > 0) return `--- ${id} (continued from character ${continuedFrom.toLocaleString('en')}) ---`;
  if (image === 'blank') return `--- ${id}: blank ---`;
  switch (p.kind) {
    case 'image_only':
      return (
        `--- ${id}: ${unit.one === 'page' ? 'no text layer (scanned or image-only page)' : 'no text (only images)'}` +
        `${image ? STATUS_TEXT[image] : ''}` +
        `${p.text ? '; the little text found is below' : ''} ---`
      );
    case 'blank':
      return `--- ${id}: blank ---`;
    case 'extraction_gap':
      return `--- ${id}: draws text that could not be extracted (font without a character map)${image ? STATUS_TEXT[image] : ''} ---`;
    case 'not_extracted':
      return `--- ${id}: not read (the file holds more text than read_file handles) ---`;
    case 'damaged':
      return `--- ${id}: could not be read (damaged) ---`;
    default:
      return `--- ${id}${p.garbled ? ' (some characters could not be decoded)' : ''}${p.cut ? ' (cut: the file holds more text than read_file handles)' : ''} ---`;
  }
}

/** Compact ranges: [3,4,5,9] → "3–5, 9". */
export function ranges(nums: number[]): string {
  const out: string[] = [];
  for (let i = 0; i < nums.length; i++) {
    let j = i;
    while (j + 1 < nums.length && nums[j + 1] === nums[j]! + 1) j++;
    out.push(i === j ? `${nums[i]}` : `${nums[i]}–${nums[j]}`);
    i = j;
  }
  return out.join(', ');
}

/** Most next calls the header lists; beyond them the last one covers the rest. */
const MAX_NEXT = 6;

/**
 * The rest of the requested range as calls sized like this window (by its characters per page), so
 * the model can ask for all of them in one turn instead of one window per model request (D21).
 * An estimate: a call whose pages turn out longer simply ends with its own next call.
 */
function nextCalls(start: number, to: number, perPage: number, budget: number, next: NextCall): string {
  const step = Math.max(1, Math.floor((budget * 0.9) / perPage));
  const calls: string[] = [];
  for (let a = start; a <= to; a += step) {
    const b = calls.length === MAX_NEXT - 1 ? to : Math.min(to, a + step - 1);
    calls.push(next({ pages: a === b ? `${a}` : `${a}-${b}` }));
    if (b === to) break;
  }
  return calls.length === 1 ? `next: ${calls[0]}` : `next, all in one turn: ${calls.join(' ; ')}`;
}

export function renderWindow(name: string, pages: ReadPage[], req: WindowRequest, next: NextCall, dataNote: string, unit: UnitName = PAGE): Window {
  const total = pages.length;
  if (total === 0) return { text: `File "${name}" has no text.`, imagePages: [] };
  const { from, to } = parsePages(req.pages, total, unit);
  const offset = req.offset ?? 0;
  const first = pages[from - 1]!;
  if (offset !== 0 && (offset < 0 || offset >= first.text.length)) {
    throw new ReasonError('bad-offset', `offset ${offset} is outside ${unit.one} ${from}. Use the offset a previous read_file call gave, or leave it out.`);
  }

  // The header, notes and closing line take at most FRAME characters; the pages get the rest.
  const budget = Math.max(1000, req.maxChars - FRAME);
  const blocks: string[] = [];
  let used = 0;
  let last = from - 1;
  let cut: { page: number; offset: number } | null = null;
  const imagePages: number[] = [];
  const maxImages = req.maxImages ?? 0;
  for (let n = from; n <= to; n++) {
    const p = pages[n - 1]!;
    const tried = req.imageStatus?.get(n);
    const asImage = maxImages > 0 && (p.kind === 'image_only' || p.kind === 'extraction_gap');
    if (asImage) {
      // At most maxImages attached images per call; a page with no usable image does not count.
      // A page not tried yet is one more image to make, unless the call is full or no more will
      // be made: then the window ends before it.
      if (tried === undefined) {
        if (req.final || imagePages.length >= maxImages) break;
        imagePages.push(n);
      } else if (tried === 'attached') imagePages.push(n);
    }
    const start = n === from ? offset : 0;
    // A page not tried yet is sized as "attached": every status is the same length, so a later
    // render with real statuses keeps at least this window.
    const status = tried ?? (asImage ? 'attached' : undefined);
    const head = marker(n, p, start, unit, status);
    const body = p.text.slice(start);
    const size = head.length + 1 + body.length + 2;
    if (used + size > budget) {
      if (n === from) {
        // One page larger than the whole window: send its first part, cut at a line or a space.
        const room = Math.max(500, budget - head.length - 2);
        let end = body.lastIndexOf('\n', room);
        if (end < room * 0.8) end = body.lastIndexOf(' ', room);
        let skip = 1; // the newline or space itself is dropped, not repeated in the next part
        if (end < room * 0.8) {
          end = room;
          skip = 0;
          // Never split a surrogate pair (maths letters live above U+FFFF).
          const c = body.charCodeAt(end - 1);
          if (c >= 0xd800 && c <= 0xdbff) end -= 1;
        }
        blocks.push(`${head}\n${escapeMarkers(body.slice(0, end))}`);
        used += head.length + 1 + end + 2;
        cut = { page: n, offset: start + end + skip };
        last = n;
      }
      break;
    }
    blocks.push(body ? `${head}\n${escapeMarkers(body)}` : head);
    used += size;
    last = n;
  }

  let nextText: string;
  if (cut) nextText = `next: ${next({ pages: cut.page === to ? `${cut.page}` : `${cut.page}-${to}`, offset: cut.offset })}`;
  else if (last < to) nextText = nextCalls(last + 1, to, Math.max(1, used) / (last - from + 1), budget, next);
  else if (to < total) nextText = `end of the requested ${unit.many} (the file continues to ${unit.one} ${total})`;
  else nextText = 'end of file';

  const shown = cut && cut.page === from && last === from ? `${unit.one} ${from} (part)` : from === last ? `${unit.one} ${from}` : `${unit.many} ${from}\u2013${last}`;
  const attached = imagePages.filter((n) => n <= last && req.imageStatus?.get(n) === 'attached');
  const noText: number[] = [];
  for (let n = from; n <= last; n++) if (['image_only', 'extraction_gap', 'damaged'].includes(pages[n - 1]!.kind) && !attached.includes(n) && req.imageStatus?.get(n) !== 'blank') noText.push(n);
  const notes: string[] = [];
  const list = (nums: number[]) => {
    const l = ranges(nums);
    return l.length > 400 ? `${l.slice(0, l.lastIndexOf(',', 400))}, \u2026 (${nums.length} ${unit.many} in all)` : l;
  };
  if (attached.length) {
    const what = unit.one === 'page' ? 'no readable text' : 'the largest picture of each';
    notes.push(`${unit.many[0]!.toUpperCase()}${unit.many.slice(1)} shown as images below (${what}): ${list(attached)}. Read them from the images.`);
  }
  if (noText.length) {
    notes.push(`${unit.many[0]!.toUpperCase()}${unit.many.slice(1)} without readable text: ${list(noText)}. Their content is not in this text; to see them, the student can download_file it and drag the file into the chat.`);
  }
  const content = `${blocks.join('\n\n')}\n\n${END_MARK}`;
  const rest = [...notes, dataNote, '', content].join('\n');
  const head = (chars: number) => `File "${name}" \u00b7 ${shown} of ${total} \u00b7 ${chars.toLocaleString('en')} chars \u00b7 ${nextText}`;
  // The count in the header is the whole result, header included.
  let chars = rest.length + 1 + head(0).length;
  chars += head(chars).length - head(0).length;
  return { text: `${head(chars)}\n${rest}`, imagePages: imagePages.filter((n) => n <= last) };
}

/** Header, notes, data line and closing line; FRAME bounds them so the result stays within max_chars. */
const FRAME = 1200;
export const END_MARK = '--- end of file content ---';

/** A line in the file that looks like one of our markers is altered, so a PDF cannot fake one. */
function escapeMarkers(text: string): string {
  return text.replace(/^---/gm, '- --');
}
