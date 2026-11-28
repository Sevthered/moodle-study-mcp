import { Worker } from 'node:worker_threads';
import { Limiter } from '../moodle/limiter.js';
import { log } from '../log.js';
import type { RawPage, WorkerResult } from './pdf-worker.js';

export type { PageKind, RawPage } from './pdf-worker.js';

/** Limits for one extraction (R8 §Safety). The input size is capped before download. */
export const EXTRACT_LIMITS = { timeoutMs: 30_000, heapMb: 512, maxChars: 2_000_000 };

export class PdfReadError extends Error {
  readonly reason: 'password' | 'invalid' | 'timeout' | 'memory' | 'crash';
  constructor(reason: PdfReadError['reason'], message: string) {
    super(message);
    this.reason = reason;
    this.name = 'PdfReadError';
  }
}

const MESSAGES: Record<PdfReadError['reason'], string> = {
  password: 'The PDF is password-protected, so its text cannot be read here. Use download_file and open it on the computer.',
  invalid: 'The file is not a readable PDF (damaged or not really a PDF). Use download_file and open it on the computer.',
  timeout: 'Reading the PDF took too long and was stopped. Use download_file and open it on the computer.',
  memory: 'The PDF needed too much memory to read and was stopped. Use download_file and open it on the computer.',
  crash: 'Reading the PDF failed unexpectedly. Use download_file and open it on the computer.',
};

// The TypeScript source runs under type stripping in tests; the build runs the compiled file.
const WORKER_URL = new URL(import.meta.url.endsWith('.ts') ? './pdf-worker.ts' : './pdf-worker.js', import.meta.url);

/**
 * Extracts every page's raw text in a worker thread with a heap limit and a wall-clock timeout:
 * a hostile or huge PDF can only kill the worker, never the server. The bytes are transferred,
 * not copied, so the caller must not use them afterwards.
 */
export function extractPdf(bytes: Uint8Array, limits: Partial<typeof EXTRACT_LIMITS> = {}): Promise<RawPage[]> {
  // One extraction at a time in the whole process: N parallel reads must not mean N x 512 MB heaps.
  return EXTRACTIONS.run(() => extractOnce(bytes, { ...EXTRACT_LIMITS, ...limits }));
}

const EXTRACTIONS = new Limiter(1, 0);

function extractOnce(bytes: Uint8Array, l: typeof EXTRACT_LIMITS): Promise<RawPage[]> {
  return new Promise((resolve, reject) => {
    let settled = false;
    const done = (fn: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      void worker.terminate();
      fn();
    };
    const fail = (reason: PdfReadError['reason']) => done(() => reject(new PdfReadError(reason, MESSAGES[reason])));
    const worker = new Worker(WORKER_URL, {
      workerData: { bytes, maxChars: l.maxChars },
      transferList: [bytes.buffer as ArrayBuffer],
      resourceLimits: { maxOldGenerationSizeMb: l.heapMb },
      stdout: true,
      stderr: true,
    });
    // pdf.js may print warnings; stdout is the MCP protocol, so the worker's output is drained, never shown.
    worker.stdout.resume();
    worker.stderr.resume();
    const timer = setTimeout(() => fail('timeout'), l.timeoutMs);
    worker.on('message', (r: WorkerResult) => done(() => (r.ok ? resolve(r.pages) : reject(new PdfReadError(r.reason, MESSAGES[r.reason])))));
    worker.on('error', (err: NodeJS.ErrnoException) => {
      // The code only (e.g. ERR_MODULE_NOT_FOUND for a broken bundle), never a path or PDF text.
      log('warn', `pdf worker failed: ${err.code ?? err.name}`);
      fail(err.code === 'ERR_WORKER_OUT_OF_MEMORY' ? 'memory' : 'crash');
    });
    worker.on('exit', () => fail('crash'));
  });
}
