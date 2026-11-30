import { isAllowed } from './allowlist.js';
import { AuthExpiredError, FileGoneError, FileTooLargeError, HttpError, MoodleError, NotAllowedError } from './errors.js';
import { Limiter } from './limiter.js';
import { log } from '../log.js';
import { ReasonError } from '../errors.js';

export type FetchLike = (url: string, init: RequestInit) => Promise<Response>;

export interface ClientOptions {
  fetch?: FetchLike;
  limiter?: Limiter;
  maxTries?: number;
  sleep?: (ms: number) => Promise<void>;
  random?: () => number;
  downloadTimeouts?: Partial<typeof DOWNLOAD_TIMEOUTS>;
  /** Whole REST call, from request start to the last body byte. */
  restTimeoutMs?: number;
}

export interface DownloadOptions {
  /** Hard cap: the download is aborted, and nothing kept, past this many bytes. */
  maxBytes: number;
  /** Receives the body chunk by chunk, inside the limiter slot. */
  write: (chunk: Uint8Array) => Promise<void> | void;
  signal?: AbortSignal;
}

export interface DownloadResult {
  bytes: number;
  contentType: string | null;
}

/** Time to the response headers, longest silence between chunks, and whole download. */
export const DOWNLOAD_TIMEOUTS = { headersMs: 30_000, idleMs: 30_000, totalMs: 5 * 60_000 };

type Params = Record<string, unknown>;

const SITE_INFO = 'core_webservice_get_site_info';
const MAX_RETRY_AFTER_MS = 30_000;

/** Retry-After is either delta-seconds or an HTTP-date. */
export function retryAfterMs(header: string | null, now = Date.now()): number | null {
  if (header === null) return null;
  const seconds = Number(header);
  if (header.trim() !== '' && Number.isFinite(seconds)) return Math.max(0, seconds * 1000);
  const date = Date.parse(header);
  return Number.isNaN(date) ? null : Math.max(0, date - now);
}

function isRedirectError(err: unknown): boolean {
  const cause = (err as { cause?: { message?: string } })?.cause?.message ?? '';
  return /redirect/i.test(cause) || /redirect/i.test((err as Error)?.message ?? '');
}

/**
 * The only URLs a download may go to: this site's origin, under <wwwroot>/webservice/pluginfile.php
 * (path form, or ?file= on sites without slash arguments). Listings HTML-escape "&" — decode it.
 */
export function pluginfileUrl(wwwroot: string, fileurl: string): string {
  let url: URL;
  try {
    url = new URL(fileurl.replace(/&amp;/g, '&'));
  } catch {
    throw new HttpError(0, 'Moodle listed the file with an invalid address; refusing to download it.');
  }
  const root = new URL(wwwroot);
  const base = `${root.pathname.replace(/\/+$/, '')}/webservice/pluginfile.php`;
  const pathOk = url.pathname.startsWith(`${base}/`) || (url.pathname === base && url.searchParams.has('file'));
  if (url.origin !== root.origin || !pathOk || url.username || url.password) {
    throw new HttpError(0, 'The file is not served by this Moodle site (it may be stored elsewhere); refusing to send the token there.');
  }
  // The token goes in the POST body only.
  url.searchParams.delete('token');
  return url.toString();
}

/** Reads at most `max` bytes of a body as text, then cancels the rest. */
export async function readCapped(response: Response, max: number): Promise<string> {
  const reader = response.body?.getReader();
  if (!reader) return '';
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    size += value.byteLength;
    if (size >= max) {
      await reader.cancel().catch(() => {});
      break;
    }
  }
  return Buffer.concat(chunks).subarray(0, max).toString('utf8');
}

/** Moodle REST array/object syntax: a[0]=x, o[name]=y, options[0][name]=z. */
export function flattenParams(params: Params, prefix = '', out = new URLSearchParams()): URLSearchParams {
  for (const [key, value] of Object.entries(params)) {
    const name = prefix ? `${prefix}[${key}]` : key;
    if (value === undefined || value === null) continue;
    if (Array.isArray(value)) {
      value.forEach((item, i) => {
        if (item !== null && typeof item === 'object') flattenParams(item as Params, `${name}[${i}]`, out);
        else out.append(`${name}[${i}]`, String(item));
      });
    } else if (typeof value === 'object') {
      flattenParams(value as Params, name, out);
    } else if (typeof value === 'boolean') {
      out.append(name, value ? '1' : '0');
    } else {
      out.append(name, String(value));
    }
  }
  return out;
}

/**
 * One client per site. Enforces the read-only allow-list, sends the token only in the POST
 * body, limits concurrency and rate, retries transient failures with backoff, and stops the
 * site for good on an auth error.
 */
export class MoodleClient {
  private stopped = false;
  private readonly fetch: FetchLike;
  private readonly limiter: Limiter;
  private readonly maxTries: number;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly random: () => number;
  private readonly downloadTimeouts: Partial<typeof DOWNLOAD_TIMEOUTS>;
  private readonly restTimeoutMs: number;
  /** One file download per site at a time, on top of the shared limiter. */
  private readonly downloads = new Limiter(1, 0);

  constructor(
    readonly wwwroot: string,
    private readonly token: string,
    opts: ClientOptions = {},
  ) {
    this.fetch = opts.fetch ?? ((url, init) => fetch(url, init));
    this.limiter = opts.limiter ?? new Limiter();
    this.maxTries = opts.maxTries ?? 3;
    this.sleep = opts.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
    this.random = opts.random ?? Math.random;
    this.downloadTimeouts = opts.downloadTimeouts ?? {};
    this.restTimeoutMs = opts.restTimeoutMs ?? 60_000;
  }

  async call<T>(fn: string, params: Params = {}, signal?: AbortSignal): Promise<T> {
    if (!isAllowed(fn)) throw new NotAllowedError(fn);
    if (this.stopped) throw new AuthExpiredError(this.wwwroot);
    try {
      return await this.send<T>(fn, params, signal);
    } catch (err) {
      // Moodle also answers accessexception when a function is missing from the service or
      // blocked for this user. Only treat it as an expired session if site info fails too.
      if (err instanceof MoodleError && err.code === 'accessexception' && fn !== SITE_INFO) {
        await this.send(SITE_INFO, {}, signal);
        throw new MoodleError('accessexception', `${fn} is not available to this account on this site.`);
      }
      throw err;
    }
  }

  private async send<T>(fn: string, params: Params, signal?: AbortSignal): Promise<T> {
    const body = flattenParams({ ...params, wstoken: this.token, wsfunction: fn, moodlewsrestformat: 'json' });
    const url = `${this.wwwroot}/webservice/rest/server.php`;

    for (let attempt = 1; ; attempt++) {
      let outcome: { status: number; retryAfter: string | null; data?: unknown; notJson?: boolean };
      let timedOut = false;
      try {
        // The body is read inside the slot: a slow response still counts as a request in flight.
        outcome = await this.limiter.run(async () => {
          // Timed from the start of the request, not from the wait for a slot.
          const timeout = AbortSignal.timeout(this.restTimeoutMs);
          timeout.addEventListener('abort', () => (timedOut = true), { once: true });
          const response = await this.fetch(url, {
            method: 'POST',
            headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
            body: body.toString(),
            signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
            // A redirect would re-send the POST body — token included — to wherever it points.
            redirect: 'error',
          });
          if (!response.ok) {
            await response.body?.cancel().catch(() => {});
            return { status: response.status, retryAfter: response.headers.get('retry-after') };
          }
          const text = await response.text();
          try {
            return { status: response.status, retryAfter: null, data: JSON.parse(text) as unknown };
          } catch {
            // A maintenance or proxy error page: answered, so not retried.
            return { status: response.status, retryAfter: null, notJson: true };
          }
        });
      } catch (err) {
        if (signal?.aborted) throw err;
        if (timedOut) throw new HttpError(0, `${this.wwwroot} did not answer ${fn} within ${Math.round(this.restTimeoutMs / 1000)} s. Try again later.`);
        if (isRedirectError(err)) {
          throw new HttpError(0, `${this.wwwroot} answered with a redirect; refusing to follow it with the token. Check the site URL.`);
        }
        if (attempt >= this.maxTries) throw new HttpError(0, `Network error calling ${fn}: ${(err as Error).message}`);
        await this.backoff(attempt, null, fn);
        continue;
      }

      const { status } = outcome;
      if (status === 429 || status >= 500) {
        await this.retryOrThrow(attempt, status, outcome.retryAfter, fn);
        continue;
      }
      if (status >= 300 && status < 400) {
        throw new HttpError(status, `${this.wwwroot} answered with a redirect; refusing to follow it with the token. Check the site URL.`);
      }
      if (status < 200 || status >= 300) throw new HttpError(status, `HTTP ${status} calling ${fn}`);

      if (outcome.notJson) {
        throw new HttpError(status, `${this.wwwroot} did not answer ${fn} with data (maintenance or an error page?). Try again later, or check the site in a browser.`);
      }
      const data = outcome.data;
      if (data && typeof data === 'object' && 'exception' in data) {
        const e = data as { errorcode?: string; message?: string };
        if (e.errorcode === 'invalidtoken' || (e.errorcode === 'accessexception' && fn === SITE_INFO)) {
          this.stopped = true;
          throw new AuthExpiredError(this.wwwroot);
        }
        throw new MoodleError(e.errorcode ?? 'unknown', e.message ?? `Moodle error calling ${fn}`);
      }
      return data as T;
    }
  }

  /**
   * Downloads one file from webservice/pluginfile.php: POST with the token in the body, never
   * following a redirect, streamed to `write` inside the limiter slot and aborted past `maxBytes`.
   * One download per site at a time. `fileurl` must come from a Moodle listing, never from input.
   */
  async download(fileurl: string, opts: DownloadOptions): Promise<DownloadResult> {
    if (this.stopped) throw new AuthExpiredError(this.wwwroot);
    const url = pluginfileUrl(this.wwwroot, fileurl);
    return this.downloads.run(async () => {
      for (let attempt = 1; ; attempt++) {
        // Another download may have found the token dead while this one waited for the lock.
        if (this.stopped) throw new AuthExpiredError(this.wwwroot);
        const r = await this.downloadOnce(url, opts);
        if (r.kind === 'done') return r.result;
        if (r.kind === 'retry') {
          await this.retryOrThrow(attempt, r.status, r.retryAfter, 'file download');
          if (opts.signal?.aborted) throw new ReasonError('cancelled', 'Download cancelled.');
          continue;
        }
        // Moodle answers errors as HTTP 200 + JSON, without Content-Disposition.
        const e = r.error;
        if (e.errorcode === 'invalidtoken') {
          this.stopped = true;
          throw new AuthExpiredError(this.wwwroot);
        }
        if (e.errorcode === 'accessexception') {
          await this.send(SITE_INFO, {}, opts.signal);
          throw new MoodleError('accessexception', 'This site does not allow this account to download that file.');
        }
        throw new MoodleError(e.errorcode ?? 'unknown', `Moodle refused the file (${e.errorcode ?? 'unknown error'}).`);
      }
    });
  }

  private async downloadOnce(
    url: string,
    opts: DownloadOptions,
  ): Promise<{ kind: 'done'; result: DownloadResult } | { kind: 'retry'; status: number; retryAfter: string | null } | { kind: 'error'; error: { errorcode?: string } }> {
    const t = { ...DOWNLOAD_TIMEOUTS, ...this.downloadTimeouts };
    const stop = new AbortController();
    let why = '';
    const abort = (reason: string) => {
      why ||= reason;
      stop.abort();
    };
    const onOuter = () => abort('cancelled');
    opts.signal?.addEventListener('abort', onOuter, { once: true });
    if (opts.signal?.aborted) abort('cancelled');
    let total: ReturnType<typeof setTimeout> | undefined;
    let idle: ReturnType<typeof setTimeout> | undefined;
    const rearm = () => {
      clearTimeout(idle);
      idle = setTimeout(() => abort(`stalled for ${Math.round(t.idleMs / 1000)} s`), t.idleMs);
    };
    /** An error from the caller's sink (disk full, size check): passed through as it is. */
    let sinkError: unknown = null;
    try {
      return await this.limiter.run(async () => {
        // Timed from the start of the request, not from the wait for a limiter slot.
        total = setTimeout(() => abort(`took longer than ${Math.round(t.totalMs / 1000)} s`), t.totalMs);
        idle = setTimeout(() => abort(`no answer within ${Math.round(t.headersMs / 1000)} s`), t.headersMs);
        if (stop.signal.aborted) throw new Error('aborted');
        let response: Response;
        try {
          response = await this.fetch(url, {
            method: 'POST',
            headers: { 'content-type': 'application/x-www-form-urlencoded' },
            body: new URLSearchParams({ token: this.token }).toString(),
            signal: stop.signal,
            redirect: 'error',
          });
        } catch (err) {
          if (isRedirectError(err)) throw new HttpError(0, 'The file is served from outside Moodle (redirect); refusing to follow it with the token.');
          throw err;
        }
        rearm();
        const { status } = response;
        if (status === 429 || status >= 500) {
          await response.body?.cancel().catch(() => {});
          return { kind: 'retry' as const, status, retryAfter: response.headers.get('retry-after') };
        }
        if (status >= 300 && status < 400) {
          await response.body?.cancel().catch(() => {});
          throw new HttpError(status, 'The file is served from outside Moodle (redirect); refusing to follow it with the token.');
        }
        if (status === 404) {
          await response.body?.cancel().catch(() => {});
          throw new FileGoneError();
        }
        if (status !== 200) {
          await response.body?.cancel().catch(() => {});
          throw new HttpError(status, `HTTP ${status} downloading the file.`);
        }
        const contentType = response.headers.get('content-type');
        if (/^application\/json\b/i.test(contentType ?? '') && !response.headers.has('content-disposition')) {
          const text = await readCapped(response, 64 * 1024);
          let error: { errorcode?: string } = {};
          try {
            error = JSON.parse(text) as { errorcode?: string };
          } catch {
            /* not JSON after all: reported as an unknown error */
          }
          return { kind: 'error' as const, error };
        }
        const declared = Number(response.headers.get('content-length'));
        if (Number.isFinite(declared) && declared > opts.maxBytes) {
          await response.body?.cancel().catch(() => {});
          throw new FileTooLargeError(declared, opts.maxBytes);
        }
        let bytes = 0;
        const reader = response.body?.getReader();
        if (reader) {
          for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            rearm();
            bytes += value.byteLength;
            if (bytes > opts.maxBytes) {
              await reader.cancel().catch(() => {});
              throw new FileTooLargeError(bytes, opts.maxBytes);
            }
            try {
              await opts.write(value);
            } catch (err) {
              sinkError = err;
              await reader.cancel().catch(() => {});
              throw err;
            }
          }
        }
        return { kind: 'done' as const, result: { bytes, contentType } };
      });
    } catch (err) {
      if (sinkError !== null && err === sinkError) throw err;
      if (stop.signal.aborted) {
        if (why === 'cancelled') throw err;
        throw new HttpError(0, `Download stopped: ${why}.`);
      }
      if (err instanceof HttpError || err instanceof MoodleError || err instanceof FileGoneError || err instanceof FileTooLargeError) throw err;
      throw new HttpError(0, `Network error downloading the file: ${(err as Error).message}`);
    } finally {
      clearTimeout(total);
      clearTimeout(idle);
      opts.signal?.removeEventListener('abort', onOuter);
      // Releases the connection on every path, including a sink error mid-body.
      why ||= 'done';
      stop.abort();
    }
  }

  private async retryOrThrow(attempt: number, status: number, retryAfter: string | null, what: string): Promise<void> {
    if (attempt >= this.maxTries) throw new HttpError(status, `HTTP ${status} calling ${what}`);
    const asked = retryAfterMs(retryAfter);
    if (asked !== null && asked > MAX_RETRY_AFTER_MS) {
      // Honour the server: do not retry early, and do not hang the tool call for minutes.
      throw new HttpError(status, `${this.wwwroot} is busy (HTTP ${status}) and asked to wait ${Math.ceil(asked / 1000)} s. Try again later.`);
    }
    await this.backoff(attempt, asked, what);
  }

  private async backoff(attempt: number, asked: number | null, fn: string): Promise<void> {
    let ms = 500 * 2 ** (attempt - 1) * (1 + this.random());
    if (asked !== null) ms = Math.max(ms, asked);
    ms = Math.min(ms, MAX_RETRY_AFTER_MS);
    log('warn', `retrying ${fn} in ${Math.round(ms)} ms (attempt ${attempt + 1}/${this.maxTries})`);
    await this.sleep(ms);
  }
}
