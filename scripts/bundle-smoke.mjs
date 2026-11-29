// The bundled extraction worker, end to end: PDF and Word text, slide pictures (PNG and JPEG), and a
// PDF page drawn by PDFium (WebAssembly). Run by scripts/ci-local.sh and by the Windows CI job.
// Usage: node scripts/bundle-smoke.mjs <unpacked bundle dir> <dir holding make-pdf.ts and make-office.ts>
// A file, not --input-type/-e: worker threads inherit those flags and refuse to start.
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const [bundle, fixtures] = process.argv.slice(2).map((p) => path.resolve(p));
if (!bundle || !fixtures) throw new Error('usage: bundle-smoke.mjs <bundle dir> <fixtures dir>');
const load = (...p) => import(pathToFileURL(path.join(...p)).href);

const { makePdf } = await load(fixtures, 'make-pdf.ts');
const { makeDocx, makePicturePptx } = await load(fixtures, 'make-office.ts');
const { extract, extractPdf, extractPageImages } = await load(bundle, 'dist', 'files', 'extract.js');

const fail = (what) => {
  console.error(`bundle smoke failed: ${what}`);
  process.exit(1);
};
const pages = await extractPdf(new Uint8Array(makePdf([{ lines: ['Bundle smoke: matemàtiques'] }])));
if (pages[0]?.text.trim() !== 'Bundle smoke: matemàtiques') fail('unexpected PDF text');
const units = await extract('docx', new Uint8Array(makeDocx()));
if (!units[0]?.text.startsWith('# Course guide')) fail('unexpected Word text');
const slides = await extractPageImages('pptx', new Uint8Array(makePicturePptx()), [1, 2]);
if (!slides.every((i) => 'jpeg' in i)) fail('slide pictures not decoded');
const drawn = await extractPageImages('pdf', new Uint8Array(makePdf([{ gapLines: 12 }])), [1], [1]);
if (!('jpeg' in drawn[0])) fail('PDF page not drawn by PDFium');
console.log('bundled worker: PDF and Word text, slide pictures (PNG, JPEG), PDF page drawn by PDFium');
