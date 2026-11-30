import { describe, expect, it } from 'vitest';

// Its own file, so it runs in a fresh process: the guard measures the process's RSS growth, and
// memory freed by earlier extractions in the same process can be reused without any growth (seen on
// Windows: a second PDFium run grew 0-108 MB, a first run 140+ MB).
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
