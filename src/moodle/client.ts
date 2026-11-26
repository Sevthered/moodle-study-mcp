import { isAllowed } from './allowlist.js';
import { AuthExpiredError, HttpError, MoodleError, NotAllowedError } from './errors.js';
import { Limiter } from './limiter.js';
import { log } from '../log.js';

export type FetchLike = (url: string, init: RequestInit) => Promise<Response>;

export interface ClientOptions {
  fetch?: FetchLike;
  limiter?: Limiter;
  maxTries?: number;
  sleep?: (ms: number) => Promise<void>;
  random?: () => number;
}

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
      let response: Response;
      try {
        response = await this.limiter.run(() =>
          this.fetch(url, {
            method: 'POST',
            headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
            body: body.toString(),
            signal,
            // A redirect would re-send the POST body — token included — to wherever it points.
            redirect: 'error',
          }),
        );
      } catch (err) {
        if (signal?.aborted) throw err;
        if (isRedirectError(err)) {
          throw new HttpError(0, `${this.wwwroot} answered with a redirect; refusing to follow it with the token. Check the site URL.`);
        }
        if (attempt >= this.maxTries) throw new HttpError(0, `Network error calling ${fn}: ${(err as Error).message}`);
        await this.backoff(attempt, null, fn);
        continue;
      }

      if (response.status === 429 || response.status >= 500) {
        if (attempt >= this.maxTries) throw new HttpError(response.status, `HTTP ${response.status} calling ${fn}`);
        const asked = retryAfterMs(response.headers.get('retry-after'));
        if (asked !== null && asked > MAX_RETRY_AFTER_MS) {
          // Honour the server: do not retry early, and do not hang the tool call for minutes.
          throw new HttpError(response.status, `${this.wwwroot} is busy (HTTP ${response.status}) and asked to wait ${Math.ceil(asked / 1000)} s. Try again later.`);
        }
        await this.backoff(attempt, asked, fn);
        continue;
      }
      if (response.status >= 300 && response.status < 400) {
        throw new HttpError(response.status, `${this.wwwroot} answered with a redirect; refusing to follow it with the token. Check the site URL.`);
      }
      if (!response.ok) throw new HttpError(response.status, `HTTP ${response.status} calling ${fn}`);

      const data = (await response.json()) as unknown;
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

  private async backoff(attempt: number, asked: number | null, fn: string): Promise<void> {
    let ms = 500 * 2 ** (attempt - 1) * (1 + this.random());
    if (asked !== null) ms = Math.max(ms, asked);
    ms = Math.min(ms, MAX_RETRY_AFTER_MS);
    log('warn', `retrying ${fn} in ${Math.round(ms)} ms (attempt ${attempt + 1}/${this.maxTries})`);
    await this.sleep(ms);
  }
}
