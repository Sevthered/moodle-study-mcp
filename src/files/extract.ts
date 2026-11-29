import { Worker } from 'node:worker_threads';
import { Limiter } from '../moodle/limiter.js';
import { log } from '../log.js';
import type { DocKind, PageImage, RawPage, WorkerJob, WorkerResult } from './extract-worker.js';

/** Kinds whose image-only units read_file can attach as images. */
export type ImageKind = 'pdf' | 'pptx';
export const IMAGE_KINDS: ReadonlySet<DocKind> = new Set<ImageKind>(['pdf', 'pptx']);

export type { DocKind, PageImage, PageKind, RawPage } from './extract-worker.js';

/**
 * Limits for one extraction (R8 §Safety). The input size is capped before download. heapMb bounds
 * the worker's JavaScript heap; growthMb bounds the whole process's growth while the worker runs,
 * which also covers ArrayBuffers and WebAssembly memory (PDFium can grow to 2 GB).
 */
export const EXTRACT_LIMITS = { timeoutMs: 30_000, heapMb: 512, growthMb: 768, maxChars: 2_000_000 };
/** How often the process's memory is checked while a worker runs. */
const WATCH_MS = 50;

export class PdfReadError extends Error {
  readonly reason: 'password' | 'invalid' | 'too_big' | 'binary' | 'timeout' | 'memory' | 'crash';
  constructor(reason: PdfReadError['reason'], message: string) {
    super(message);
    this.reason = reason;
    this.name = 'PdfReadError';
  }
}

const NAMES: Record<DocKind, string> = { pdf: 'PDF', docx: 'Word file', pptx: 'PowerPoint file', xlsx: 'Excel file', zip: 'ZIP archive', text: 'text file' };

function message(reason: PdfReadError['reason'], kind: DocKind): string {
  const what = NAMES[kind];
  const then = 'Use download_file and open it on the computer.';
  switch (reason) {
    case 'password':
      return `The ${what} is password-protected, so its text cannot be read here. ${then}`;
    case 'invalid':
      return `The file is not a readable ${what} (damaged, or not really that format). ${then}`;
    case 'too_big':
      return `The ${what} unpacks to more than read_file handles (it may be a "zip bomb"). ${then}`;
    case 'binary':
      return `The file does not hold plain text. ${then}`;
    case 'timeout':
      return `Reading the ${what} took too long and was stopped. ${then}`;
    case 'memory':
      return `The ${what} needed too much memory to read and was stopped. ${then}`;
    default:
      return `Reading the ${what} failed unexpectedly. ${then}`;
  }
}

// The TypeScript source runs under type stripping in tests; the build runs the compiled file.
const WORKER_URL = new URL(import.meta.url.endsWith('.ts') ? './extract-worker.ts' : './extract-worker.js', import.meta.url);

/**
 * Extracts every page's raw text in a worker thread with a heap limit and a wall-clock timeout:
 * a hostile or huge PDF can only kill the worker, never the server. The bytes are transferred,
 * not copied, so the caller must not use them afterwards.
 */
export function extractPdf(bytes: Uint8Array, limits: Partial<typeof EXTRACT_LIMITS> = {}): Promise<RawPage[]> {
  return extract('pdf', bytes, limits);
}

/**
 * Text of every unit. The bytes are transferred to the worker, unless `keep`: then the worker gets a
 * copy, made only when its turn comes (a queued call holds no extra copy).
 */
export async function extract(kind: DocKind, bytes: Uint8Array, limits: Partial<typeof EXTRACT_LIMITS> = {}, keep = false): Promise<RawPage[]> {
  const l = { ...EXTRACT_LIMITS, ...limits };
  // One extraction at a time in the whole process: N parallel reads must not mean N x 512 MB heaps.
  const r = await EXTRACTIONS.run(() => runWorker(kind, kind, { bytes: keep ? bytes.slice() : bytes, maxChars: l.maxChars }, l));
  if (!('pages' in r)) throw new PdfReadError('crash', message('crash', kind));
  return r.pages;
}

/**
 * JPEGs of the largest image on the given PDF pages or PowerPoint slides; the PDF pages in `render`
 * are drawn whole instead. The bytes are copied, so the caller keeps them.
 */
export async function extractPageImages(kind: ImageKind, bytes: Uint8Array, pages: number[], render: number[] = [], limits: Partial<typeof EXTRACT_LIMITS> = {}): Promise<PageImage[]> {
  const r = await EXTRACTIONS.run(() => runWorker(`${kind}-images`, kind, { bytes: bytes.slice(), maxChars: 0, imagePages: pages, renderPages: render }, { ...EXTRACT_LIMITS, ...limits }));
  if (!('images' in r)) throw new PdfReadError('crash', message('crash', kind));
  return r.images;
}

const EXTRACTIONS = new Limiter(1, 0);

type Done = Extract<WorkerResult, { ok: true }>;

function runWorker(job: WorkerJob, kind: DocKind, data: { bytes: Uint8Array; maxChars: number; imagePages?: number[]; renderPages?: number[] }, l: typeof EXTRACT_LIMITS): Promise<Done> {
  const bytes = data.bytes;
  return new Promise((resolve, reject) => {
    let settled = false;
    const done = (fn: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      clearInterval(watch);
      void worker.terminate();
      fn();
    };
    const fail = (reason: PdfReadError['reason']) => done(() => reject(new PdfReadError(reason, message(reason, kind))));
    const worker = new Worker(WORKER_URL, {
      workerData: { ...data, kind: job },
      transferList: [bytes.buffer as ArrayBuffer],
      resourceLimits: { maxOldGenerationSizeMb: l.heapMb },
      stdout: true,
      stderr: true,
    });
    // pdf.js may print warnings; stdout is the MCP protocol, so the worker's output is drained, never shown.
    worker.stdout.resume();
    worker.stderr.resume();
    const timer = setTimeout(() => fail('timeout'), l.timeoutMs);
    // One extraction runs at a time, so the process's growth is this worker's.
    const base = process.memoryUsage.rss();
    const watch = setInterval(() => {
      if (process.memoryUsage.rss() - base > l.growthMb * 1_048_576) {
        log('warn', 'extraction worker stopped: memory');
        fail('memory');
      }
    }, WATCH_MS);
    worker.on('message', (r: WorkerResult) => done(() => (r.ok ? resolve(r) : reject(new PdfReadError(r.reason, message(r.reason, kind))))));
    worker.on('error', (err: NodeJS.ErrnoException) => {
      // The code only (e.g. ERR_MODULE_NOT_FOUND for a broken bundle), never a path or PDF text.
      log('warn', `pdf worker failed: ${err.code ?? err.name}`);
      fail(err.code === 'ERR_WORKER_OUT_OF_MEMORY' ? 'memory' : 'crash');
    });
    worker.on('exit', () => fail('crash'));
  });
}
