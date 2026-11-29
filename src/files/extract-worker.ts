/**
 * Worker thread: file bytes → raw text per unit (PDF page, slide, sheet block, text section), plus
 * what each near-empty PDF page draws. Runs with a heap limit and a wall-clock timeout set by the
 * parent (extract.ts), so a hostile or huge file can only kill this worker. Imports only bare
 * packages and node:, and loads office.* by URL, so the TypeScript source runs under Node's type
 * stripping in tests.
 */
import { readFileSync } from 'node:fs';
import { parentPort, workerData } from 'node:worker_threads';
import { extractImages, getDocumentProxy, getResolvedPDFJS } from 'unpdf';
import jpeg from 'jpeg-js';
import type { OfficeKind } from './office.js';

export type DocKind = 'pdf' | OfficeKind;
/** What a worker does: extract a document's text, or make images of some of its pages or slides. */
export type WorkerJob = DocKind | 'pdf-images' | 'pptx-images';
export type PageKind = 'text' | 'image_only' | 'blank' | 'extraction_gap' | 'damaged' | 'not_extracted';

export interface RawPage {
  text: string;
  kind: PageKind;
  landscape: boolean;
  /** The page's text was cut at the file's character cap. */
  cut: boolean;
  /** Shown in the marker (sheet name and rows, hidden slide). */
  label?: string;
}

/** One page image for read_file: a JPEG, or why there is none. */
/** `blank`: the page itself was drawn and nothing is on it. */
export type PageImage = { page: number; jpeg: Uint8Array; width: number; height: number } | { page: number; error: 'no_image' | 'too_large' | 'blank' };

/** Limits for page images (S0: Desktop forwards up to 3 per call, about 250 KB each). */
export const IMAGE_LIMITS = { edges: [1400, 1000, 800], qualities: [80, 70, 60, 50], maxBytes: 180 * 1024, minEdge: 200 };

export type WorkerResult =
  | { ok: true; pages: RawPage[] }
  | { ok: true; images: PageImage[] }
  | { ok: false; reason: 'password' | 'invalid' | 'too_big' | 'binary' | 'crash'; message: string };

/** Pages with fewer non-space characters than this get a look at what they draw. */
const SHORT = 30;

/** The glyphs of a show-text operator's arguments (spacing numbers and missing glyphs left out). */
function glyphs(args: unknown): Array<{ isSpace?: boolean; unicode?: string }> {
  const list = Array.isArray(args) ? args[0] : null;
  return Array.isArray(list) ? list.filter((g): g is { isSpace?: boolean; unicode?: string } => !!g && typeof g === 'object') : [];
}

/**
 * A glyph that draws text: not a space character. pdf.js flags spaces only in one-byte fonts, so a
 * glyph the font maps to whitespace (a CID font's space) is a space too. A glyph with no mapping
 * at all (empty unicode) is text that cannot be extracted.
 */
const drawsGlyph = (g: { isSpace?: boolean; unicode?: string }) => !g.isSpace && !/^\s+$/.test(g.unicode ?? '');

/** C0 and C1 control characters (tab and newline kept): what a font without a character map yields. */
const CONTROL = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F]/g;

async function run(bytes: Uint8Array, maxChars: number): Promise<WorkerResult> {
  const { OPS } = await getResolvedPDFJS();
  const imageOps = new Set([
    OPS.paintImageXObject,
    OPS.paintInlineImageXObject,
    OPS.paintImageMaskXObject,
    OPS.paintImageXObjectRepeat,
    OPS.paintInlineImageXObjectGroup,
    OPS.paintImageMaskXObjectGroup,
    OPS.paintImageMaskXObjectRepeat,
  ]);
  const textOps = new Set([OPS.showText, OPS.showSpacedText, OPS.nextLineShowText, OPS.nextLineSetSpacingShowText]);

  let pdf: Awaited<ReturnType<typeof getDocumentProxy>>;
  try {
    // Data only (no URL), no system or embedded font loading: text extraction needs neither.
    pdf = await getDocumentProxy(bytes, { verbosity: 0, useSystemFonts: false, disableFontFace: true, stopAtErrors: false, maxImageSize: MAX_IMAGE_PIXELS });
  } catch (err) {
    const name = (err as Error)?.name ?? '';
    return { ok: false, reason: name === 'PasswordException' ? 'password' : 'invalid', message: name };
  }

  const pages: RawPage[] = [];
  let total = 0;
  for (let n = 1; n <= pdf.numPages; n++) {
    if (total >= maxChars) {
      pages.push({ text: '', kind: 'not_extracted', landscape: false, cut: false });
      continue;
    }
    try {
      const page = await pdf.getPage(n);
      const view = page.getViewport({ scale: 1 });
      const content = await page.getTextContent();
      // Control characters are dropped: they are not text, only codes of a font without a character map.
      let text = content.items.map((it) => ('str' in it ? it.str + (it.hasEOL ? '\n' : '') : '')).join('').replace(CONTROL, '');
      // The cap holds per page too: one page with a huge text stream must not overshoot it.
      const cut = text.length > maxChars - total;
      if (cut) text = text.slice(0, maxChars - total);
      const chars = text.replace(/\s+/g, '').length;
      let kind: PageKind = 'text';
      if (chars < SHORT) {
        const ops = await page.getOperatorList();
        const hasImage = ops.fnArray.some((op) => imageOps.has(op));
        // A page that only draws spaces draws no text.
        const drawsText = ops.fnArray.some((op, i) => textOps.has(op) && glyphs(ops.argsArray[i]).some(drawsGlyph));
        // Text drawn but none extracted is a gap even beside an image (a logo, or a scan under an
        // unreadable text layer): the page is then drawn whole, which shows both.
        if (chars === 0 && drawsText) kind = 'extraction_gap';
        else if (hasImage) kind = 'image_only';
        else if (chars === 0) kind = 'blank';
      }
      total += text.length;
      pages.push({ text, kind, landscape: view.width > view.height * 1.2, cut });
      page.cleanup();
    } catch {
      // One damaged page must not cost the whole document.
      pages.push({ text: '', kind: 'damaged', landscape: false, cut: false });
    }
  }
  await pdf.loadingTask.destroy();
  return { ok: true, pages };
}

/**
 * RGBA → opaque RGBA at most `edge` px on the long side, averaging each source box (keeps scanned
 * text legible) and blending over white: a stencil mask (common in monochrome scans) carries its
 * drawing only in the alpha channel, with black everywhere.
 */
function downscale(src: Uint8Array, w: number, h: number, edge: number): { data: Uint8Array; width: number; height: number } {
  const k = Math.min(1, edge / Math.max(w, h));
  const W = Math.max(1, Math.round(w * k));
  const H = Math.max(1, Math.round(h * k));
  const out = new Uint8Array(W * H * 4);
  for (let y = 0; y < H; y++) {
    const y0 = Math.floor((y * h) / H);
    const y1 = Math.max(y0 + 1, Math.floor(((y + 1) * h) / H));
    for (let x = 0; x < W; x++) {
      const x0 = Math.floor((x * w) / W);
      const x1 = Math.max(x0 + 1, Math.floor(((x + 1) * w) / W));
      let r = 0;
      let g = 0;
      let b = 0;
      let n = 0;
      for (let yy = y0; yy < y1; yy++) {
        for (let xx = x0; xx < x1; xx++) {
          const i = (yy * w + xx) * 4;
          const a = src[i + 3]!;
          const white = 255 - a;
          r += (src[i]! * a) / 255 + white;
          g += (src[i + 1]! * a) / 255 + white;
          b += (src[i + 2]! * a) / 255 + white;
          n++;
        }
      }
      const o = (y * W + x) * 4;
      out[o] = r / n;
      out[o + 1] = g / n;
      out[o + 2] = b / n;
      out[o + 3] = 255;
    }
  }
  return { data: out, width: W, height: H };
}

/** True when every pixel has the same colour: nothing to read (a blank or background image). */
function flat(img: { data: Uint8Array }): boolean {
  const d = img.data;
  for (let i = 4; i < d.length; i += 4) if (d[i] !== d[0] || d[i + 1] !== d[1] || d[i + 2] !== d[2]) return false;
  return true;
}

/** Images over this many pixels are not decoded (ArrayBuffers are outside the worker's heap limit). */
const MAX_IMAGE_PIXELS = 40_000_000;
/** Slide pictures are decoded by our own code, buffers and all: at most 100 MB of RGBA (a 6000x4000 photo fits). */
const MAX_PICTURE_PIXELS = 25_000_000;

/** An RGBA image as a JPEG within the size limit (quality, then size, stepped down), or why not. */
function toJpeg(page: number, img: { data: Uint8Array; width: number; height: number }, flatIs: 'no_image' | 'blank' = 'no_image'): PageImage {
  if (Math.max(img.width, img.height) < IMAGE_LIMITS.minEdge) return { page, error: 'no_image' };
  for (const edge of IMAGE_LIMITS.edges) {
    const small = downscale(img.data, img.width, img.height, edge);
    if (flat(small)) return { page, error: flatIs };
    for (const quality of IMAGE_LIMITS.qualities) {
      const out = jpeg.encode({ data: small.data, width: small.width, height: small.height }, quality).data;
      if (out.length <= IMAGE_LIMITS.maxBytes) return { page, jpeg: new Uint8Array(out), width: small.width, height: small.height };
    }
  }
  return { page, error: 'too_large' };
}

/**
 * Each page as a JPEG within the size limit: the largest image on it, or for the pages in `render`
 * (text in a font without a character map) the whole page drawn by PDFium.
 */
async function runImages(bytes: Uint8Array, pages: number[], render: Set<number>): Promise<WorkerResult> {
  // pdf.js is opened only for pages whose image is taken from the file, and it detaches the buffer it
  // is given: PDFium then gets its own copy, made only when a page also needs drawing.
  const needPdfjs = pages.some((p) => !render.has(p));
  const forPdfium = !render.size ? null : needPdfjs ? bytes.slice() : bytes;
  let pdf: Awaited<ReturnType<typeof getDocumentProxy>> | null = null;
  if (needPdfjs) {
    try {
      pdf = await getDocumentProxy(bytes, { verbosity: 0, useSystemFonts: false, disableFontFace: true, stopAtErrors: false, maxImageSize: MAX_IMAGE_PIXELS });
    } catch (err) {
      const name = (err as Error)?.name ?? '';
      return { ok: false, reason: name === 'PasswordException' ? 'password' : 'invalid', message: name };
    }
  }
  const images: PageImage[] = [];
  let pdfium: Pdfium | null | undefined;
  for (const page of pages) {
    if (render.has(page)) {
      pdfium ??= await openPdfium(forPdfium!);
      images.push(pdfium ? await renderPage(pdfium, page) : { page, error: 'no_image' });
      continue;
    }
    try {
      const found = await extractImages(pdf!, page);
      const big = found.reduce<(typeof found)[number] | null>((m, x) => (!m || x.width * x.height > m.width * m.height ? x : m), null);
      images.push(big ? toJpeg(page, big) : { page, error: 'no_image' });
    } catch {
      images.push({ page, error: 'no_image' });
    }
    // Decoded images stay in pdf.js's per-page cache otherwise.
    await pdf!.getPage(page).then((p) => p.cleanup(), () => {});
  }
  await pdf?.loadingTask.destroy();
  if (pdfium) {
    pdfium.doc.destroy();
    pdfium.lib.destroy();
  }
  return { ok: true, images };
}

type PdfiumLib = Awaited<ReturnType<typeof import('@hyzyla/pdfium').PDFiumLibrary.init>>;
interface Pdfium {
  lib: PdfiumLib;
  doc: Awaited<ReturnType<PdfiumLib['loadDocument']>>;
}

/**
 * PDFium (WebAssembly) with the document loaded, or null when it cannot be loaded or cannot open the
 * document (the other pages' images are still made). Loaded only when a page needs drawing; the
 * .wasm is read from the package's own folder (no fetch, no network). Its memory (up to 2 GB) is
 * outside the heap limit: the parent stops the worker when the process grows too much (extract.ts).
 */
async function openPdfium(bytes: Uint8Array): Promise<Pdfium | null> {
  let lib: PdfiumLib;
  try {
    const wasm = capWasmMemory(readFileSync(new URL('pdfium.wasm', import.meta.resolve('@hyzyla/pdfium'))), PDFIUM_MAX_PAGES);
    if (!wasm) return null;
    const { PDFiumLibrary } = await import('@hyzyla/pdfium');
    lib = await PDFiumLibrary.init({ wasmBinary: wasm });
  } catch {
    return null;
  }
  try {
    return { lib, doc: await lib.loadDocument(bytes) };
  } catch {
    lib.destroy();
    return null;
  }
}

/** PDFium's memory ceiling, in 64 KiB wasm pages: 512 MB instead of the module's 2 GB. */
const PDFIUM_MAX_PAGES = 8192;

/**
 * The module with its own memory's maximum lowered to `maxPages`, rewritten in place (LEB128 padded
 * to the old field's length, which WebAssembly allows); a grow past it then fails as an allocation
 * failure inside the module. Null when the layout is not the expected one, so PDFium is not used.
 */
export function capWasmMemory(wasm: Uint8Array, maxPages: number): Uint8Array | null {
  const out = new Uint8Array(wasm);
  let at = 8;
  const leb = (): number => {
    let value = 0;
    for (let shift = 0; shift < 35; shift += 7) {
      const byte = out[at++]!;
      value += (byte & 0x7f) * 2 ** shift;
      if (!(byte & 0x80)) return value;
    }
    throw new Error('bad LEB128');
  };
  try {
    while (at < out.length) {
      const id = out[at++]!;
      const size = leb();
      const end = at + size;
      if (id === 5) {
        if (leb() !== 1 || out[at++] !== 1) return null; // one memory, with a maximum, 32-bit
        if (leb() > maxPages) return null; // its minimum is already above the cap
        const start = at;
        if (leb() <= maxPages) return out; // already within the cap
        const width = at - start;
        for (let i = 0, v = maxPages; i < width; i++, v = Math.floor(v / 128)) out[start + i] = (v & 0x7f) | (i < width - 1 ? 0x80 : 0);
        return Math.floor(maxPages / 128 ** width) === 0 ? out : null;
      }
      at = end;
    }
  } catch {
    return null;
  }
  return null;
}

/** One page drawn by PDFium, at most IMAGE_LIMITS.edges[0] px on the long side, as a JPEG. */
async function renderPage({ doc }: Pdfium, page: number): Promise<PageImage> {
  let p: ReturnType<Pdfium['doc']['getPage']> | null = null;
  try {
    p = doc.getPage(page - 1);
    const { originalWidth: w, originalHeight: h } = p.getOriginalSize();
    const scale = IMAGE_LIMITS.edges[0]! / Math.max(w, h);
    if (!Number.isFinite(scale) || scale <= 0) return { page, error: 'no_image' };
    const img = await p.render({ scale, colorSpace: 'RGBA' });
    // The whole page drawn and nothing on it: the page is blank, whatever its text layer said.
    return toJpeg(page, img, 'blank');
  } catch {
    return { page, error: 'no_image' };
  } finally {
    p?.close();
  }
}

/** Each slide's largest picture (PNG or JPEG) as a JPEG within the size limit. */
async function runSlideImages(bytes: Uint8Array, slides: number[]): Promise<WorkerResult> {
  const { slidePictures, OfficeError } = await local<typeof import('./office.js')>('office');
  const { decodePng, isPng } = await local<typeof import('./png.js')>('png');
  let pictures: Map<number, Uint8Array | null>;
  try {
    pictures = slidePictures(bytes, slides);
  } catch (err) {
    if (err instanceof OfficeError) return { ok: false, reason: err.reason, message: err.name };
    throw err;
  }
  const images = slides.map((page): PageImage => {
    const pic = pictures.get(page);
    try {
      const img = !pic ? null : isPng(pic) ? decodePng(pic, MAX_PICTURE_PIXELS) : jpegPicture(pic);
      return img ? toJpeg(page, img) : { page, error: 'no_image' };
    } catch {
      return { page, error: 'no_image' };
    }
  });
  return { ok: true, images };
}

/** A JPEG file → RGBA, within the pixel limit; null when it is not a JPEG jpeg-js can read. */
function jpegPicture(bytes: Uint8Array): { data: Uint8Array; width: number; height: number } | null {
  if (bytes[0] !== 0xff || bytes[1] !== 0xd8) return null;
  const img = jpeg.decode(bytes, { useTArray: true, formatAsRGBA: true, maxResolutionInMP: MAX_PICTURE_PIXELS / 1e6, maxMemoryUsageInMB: 200 });
  return { data: img.data, width: img.width, height: img.height };
}

/** A sibling module of this worker, loaded by URL (see the header). */
function local<T>(name: string): Promise<T> {
  return import(new URL(import.meta.url.endsWith('.ts') ? `./${name}.ts` : `./${name}.js`, import.meta.url).href) as Promise<T>;
}

async function runOffice(kind: OfficeKind, bytes: Uint8Array, maxChars: number): Promise<WorkerResult> {
  const { extractOffice, OfficeError } = await local<typeof import('./office.js')>('office');
  try {
    const units = extractOffice(kind, bytes, maxChars);
    return { ok: true, pages: units.map((u) => ({ text: u.text, kind: u.kind, landscape: false, cut: u.cut, label: u.label })) };
  } catch (err) {
    if (err instanceof OfficeError) return { ok: false, reason: err.reason, message: err.name };
    throw err;
  }
}

if (parentPort) {
  const { bytes, maxChars, kind, imagePages, renderPages } = workerData as { bytes: Uint8Array; maxChars: number; kind: WorkerJob; imagePages?: number[]; renderPages?: number[] };
  const job =
    kind === 'pdf-images' ? runImages(bytes, imagePages ?? [], new Set(renderPages)) : kind === 'pptx-images' ? runSlideImages(bytes, imagePages ?? []) : kind === 'pdf' ? run(bytes, maxChars) : runOffice(kind, bytes, maxChars);
  job.then(
    (result) => parentPort!.postMessage(result),
    // An unexpected exception is our bug, not a bad file: say so honestly.
    (err) => parentPort!.postMessage({ ok: false, reason: 'crash', message: (err as Error)?.name ?? 'Error' } satisfies WorkerResult),
  );
}
