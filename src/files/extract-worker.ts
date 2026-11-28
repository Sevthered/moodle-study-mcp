/**
 * Worker thread: file bytes → raw text per unit (PDF page, slide, sheet block, text section), plus
 * what each near-empty PDF page draws. Runs with a heap limit and a wall-clock timeout set by the
 * parent (extract.ts), so a hostile or huge file can only kill this worker. Imports only bare
 * packages and node:, and loads office.* by URL, so the TypeScript source runs under Node's type
 * stripping in tests.
 */
import { parentPort, workerData } from 'node:worker_threads';
import { getDocumentProxy, getResolvedPDFJS } from 'unpdf';
import type { OfficeKind } from './office.js';

export type DocKind = 'pdf' | OfficeKind;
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

export type WorkerResult =
  | { ok: true; pages: RawPage[] }
  | { ok: false; reason: 'password' | 'invalid' | 'too_big' | 'binary' | 'crash'; message: string };

/** Pages with fewer non-space characters than this get a look at what they draw. */
const SHORT = 30;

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
    pdf = await getDocumentProxy(bytes, { verbosity: 0, useSystemFonts: false, disableFontFace: true, stopAtErrors: false });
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
      let text = content.items.map((it) => ('str' in it ? it.str + (it.hasEOL ? '\n' : '') : '')).join('');
      // The cap holds per page too: one page with a huge text stream must not overshoot it.
      const cut = text.length > maxChars - total;
      if (cut) text = text.slice(0, maxChars - total);
      const chars = text.replace(/\s+/g, '').length;
      let kind: PageKind = 'text';
      if (chars < SHORT) {
        const ops = await page.getOperatorList();
        const hasImage = ops.fnArray.some((op) => imageOps.has(op));
        const drawsText = ops.fnArray.some((op) => textOps.has(op));
        if (hasImage) kind = 'image_only';
        else if (chars === 0) kind = drawsText ? 'extraction_gap' : 'blank';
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

async function runOffice(kind: OfficeKind, bytes: Uint8Array, maxChars: number): Promise<WorkerResult> {
  const url = new URL(import.meta.url.endsWith('.ts') ? './office.ts' : './office.js', import.meta.url);
  const { extractOffice, OfficeError } = (await import(url.href)) as typeof import('./office.js');
  try {
    const units = extractOffice(kind, bytes, maxChars);
    return { ok: true, pages: units.map((u) => ({ text: u.text, kind: u.kind, landscape: false, cut: u.cut, label: u.label })) };
  } catch (err) {
    if (err instanceof OfficeError) return { ok: false, reason: err.reason, message: err.name };
    throw err;
  }
}

if (parentPort) {
  const { bytes, maxChars, kind } = workerData as { bytes: Uint8Array; maxChars: number; kind: DocKind };
  (kind === 'pdf' ? run(bytes, maxChars) : runOffice(kind, bytes, maxChars)).then(
    (result) => parentPort!.postMessage(result),
    // An unexpected exception is our bug, not a bad file: say so honestly.
    (err) => parentPort!.postMessage({ ok: false, reason: 'crash', message: (err as Error)?.name ?? 'Error' } satisfies WorkerResult),
  );
}
