/**
 * Worker thread: PDF bytes → raw text per page, plus what each near-empty page draws. Runs with a
 * heap limit and a wall-clock timeout set by the parent (extract.ts), so a hostile or huge PDF can
 * only kill this worker. Self-contained (only `unpdf` and node:), so the TypeScript source can run
 * under Node's type stripping in tests.
 */
import { parentPort, workerData } from 'node:worker_threads';
import { getDocumentProxy, getResolvedPDFJS } from 'unpdf';

export type PageKind = 'text' | 'image_only' | 'blank' | 'extraction_gap' | 'damaged' | 'not_extracted';

export interface RawPage {
  text: string;
  kind: PageKind;
  landscape: boolean;
  /** The page's text was cut at the file's character cap. */
  cut: boolean;
}

export type WorkerResult =
  | { ok: true; pages: RawPage[] }
  | { ok: false; reason: 'password' | 'invalid'; message: string };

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

if (parentPort) {
  const { bytes, maxChars } = workerData as { bytes: Uint8Array; maxChars: number };
  run(bytes, maxChars).then(
    (result) => parentPort!.postMessage(result),
    (err) => parentPort!.postMessage({ ok: false, reason: 'invalid', message: (err as Error)?.name ?? 'Error' } satisfies WorkerResult),
  );
}
