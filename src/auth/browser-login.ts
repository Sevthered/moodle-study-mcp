import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { decodeAppToken, launchUrl, newPassport } from './apptoken.js';
import { log } from '../log.js';
import { redact } from '../redact.js';
import { ReasonError } from '../errors.js';

export interface BrowserLoginOptions {
  wwwroot: string;
  /** Other spellings of `wwwroot` that may sign the app link (signatureBases). */
  altWwwroots?: string[];
  timeoutMs?: number;
  signal?: AbortSignal;
  /**
   * The site's `typeoflogin` is 1 ("via the app"). Moodle's launch.php then refuses to run unless it
   * is the first page after a fresh login ($SESSION->justloggedin), so the flow starts at the login
   * page instead and steers the post-login redirect to launch.php.
   */
  viaLoginPage?: boolean;
  /** Test hook: start headless. Real logins are always headed (the user types the password). */
  headless?: boolean;
  /**
   * Host to confirm before anything loads from the site. Text from a course or a file can make the
   * assistant add a look-alike site and call login; only the student can click this local page.
   */
  confirmHost?: string;
  /** Test hook: click this button on the confirmation page (headless tests). */
  confirmClick?: 'yes' | 'no';
}

/** The local page shown before the first sign-in to a site. `host` is shown as given (punycode). */
export function confirmPageHtml(host: string): string {
  const h = host.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Confirm the site - Moodle Study</title>
<style>body{font:17px/1.5 system-ui,sans-serif;margin:0;display:grid;place-items:center;min-height:100vh;background:#f4f6f7;color:#14161a}
main{max-width:34rem;margin:24px;padding:28px;background:#fff;border-radius:10px;box-shadow:0 1px 3px #0002}
h1{font-size:22px;line-height:1.3;margin:0 0 12px}code{font-size:20px;background:#eef1f3;padding:2px 6px;border-radius:4px;overflow-wrap:anywhere}
.b{display:flex;gap:12px;margin:20px 0 12px;flex-wrap:wrap}button{font:inherit;padding:10px 18px;border-radius:6px;border:1px solid #0b5d63;cursor:pointer}
#yes{background:#0b5d63;color:#fff}#no{background:#fff;color:#0b5d63}p.s{color:#5b6168;font-size:15px;margin:0}</style></head>
<body><main><h1>Your AI assistant wants you to sign in to <code>${h}</code></h1>
<p>Is this the address of your Moodle site?</p>
<div class="b"><button id="yes" type="button">Yes, continue</button><button id="no" type="button">No, close</button></div>
<p class="s">If you did not ask to sign in, close this window.</p></main>
<script>for(const id of ['yes','no'])document.getElementById(id).onclick=()=>{document.querySelectorAll('button').forEach(b=>b.disabled=true);document.documentElement.dataset.choice=id};</script>
</body></html>`;
}

const APP_LAUNCH = /^[a-z][a-z0-9+.-]*:\/\/token=/i;
const PROFILE_PREFIX = 'moodle-study-login-';
/** Leftover profiles older than this are swept on the next login (a live login lasts ≤ timeoutMs). */
const STALE_PROFILE_MS = 6 * 60 * 60_000;
/**
 * Time limit of layer 1 of a typeoflogin=1 sign-in (the background launch.php request). It must end
 * before the login page opens: it shares the cookie jar, and a late answer would replace the page's
 * MoodleSession cookie in the middle of the sign-in. Known limit: on Moodle 4.5+ with SAML2 or OIDC
 * this request is the only layer that works, so a site that needs longer for it cannot sign in this
 * way (Moodle answers it, not signed in, with an early error page, so 10 s is generous).
 */
export const LAUNCH_PREFETCH_TIMEOUT_MS = 10_000;

/** "2 seconds", "1 minute", "90 seconds", "5 minutes". */
export function formatDuration(ms: number): string {
  const plural = (n: number, unit: string) => `${n} ${unit}${n === 1 ? '' : 's'}`;
  const seconds = Math.max(1, Math.round(ms / 1000));
  return seconds % 60 === 0 ? plural(seconds / 60, 'minute') : plural(seconds, 'second');
}

/**
 * Deletes a throwaway browser profile. Never throws: a cleanup failure must not replace the login
 * result. Retries because Chrome child processes (notably on Windows) release file locks late.
 * Returns false when the directory could not be removed.
 */
export function removeProfile(dir: string): boolean {
  try {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    return true;
  } catch (err) {
    log('warn', `login: could not delete the temporary browser profile ${path.basename(dir)} in the temp folder (${(err as NodeJS.ErrnoException).code ?? 'error'}); it will be retried on the next login`);
    return false;
  }
}

/** Removes profiles left behind by an earlier login that was killed or failed to clean up. */
export function sweepStaleProfiles(tmp = os.tmpdir(), now = Date.now()): void {
  let names: string[];
  try {
    names = fs.readdirSync(tmp).filter((n) => n.startsWith(PROFILE_PREFIX));
  } catch {
    return;
  }
  for (const name of names) {
    const dir = path.join(tmp, name);
    try {
      if (now - fs.statSync(dir).mtimeMs > STALE_PROFILE_MS) removeProfile(dir);
    } catch {
      /* vanished or unreadable: not ours to worry about */
    }
  }
}

/** True for `<wwwroot>/admin/tool/mobile/launch.php` (any query). */
export function isLaunchPhpUrl(url: string, wwwroot: string): boolean {
  try {
    const u = new URL(url);
    return u.origin + u.pathname === `${wwwroot}/admin/tool/mobile/launch.php`;
  } catch {
    return false;
  }
}

/**
 * The address that gave a request its URL: the response that redirected to it, else the page that
 * opened it. During a redirect the frame still shows the page before it, which can be another site's.
 * Null when there is none (a service worker, a page that is gone).
 */
function issuerOf(req: { redirectedFrom(): { url(): string } | null; frame(): { url(): string } }): string | null {
  try {
    return (req.redirectedFrom() ?? req.frame()).url();
  } catch {
    return null;
  }
}

/** True for Moodle's post-login `login/index.php?testsession=<id>` hop, which redirects to wantsurl. */
export function isTestSessionUrl(url: string, wwwroot: string): boolean {
  try {
    const u = new URL(url);
    return u.origin + u.pathname === `${wwwroot}/login/index.php` && u.searchParams.has('testsession');
  } catch {
    return false;
  }
}

/**
 * Opens the user's installed Chrome (or Edge) with a throwaway profile at launch.php, lets the
 * user complete the institution's SSO, and captures the `moodlemobile://token=…` redirect with a
 * CDP Fetch hook at Response stage. `page.route` cannot do this: it only sees the first URL of a
 * redirect chain. The password never touches this process; the token is never logged.
 *
 * For `typeoflogin = 1` sites (`viaLoginPage`), launch.php only works as the first page after a
 * login, so three independent layers steer the post-login redirect there:
 *  1. launch.php is fetched once in the background first: Moodle 4.5+ sets a `tool_mobile_launch`
 *     cookie before refusing, and its after-login hook then sets wantsurl to launch.php for any
 *     auth plugin (SAML2 and OIDC included);
 *  2. login/index.php is opened with launch.php as Referer (Moodle keeps a local Referer as wantsurl);
 *  3. the post-login `testsession` redirect is pointed at launch.php (forced SSO on Moodle < 4.5).
 * If Moodle shows a page between login and launch.php (site policy, password change), that page
 * clears justloggedin and launch.php answers with an error page; the login then fails at once.
 */
export async function captureTokenViaBrowser(opts: BrowserLoginOptions): Promise<string> {
  const { chromium } = await import('playwright-core');
  const origin = new URL(opts.wwwroot).origin;
  const passport = newPassport();
  const timeoutMs = opts.timeoutMs ?? 5 * 60_000;
  sweepStaleProfiles();
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), PROFILE_PREFIX));

  const launch = async (channel: string) =>
    chromium.launchPersistentContext(profile, {
      channel,
      // Playwright's default is --no-sandbox. This browser opens a site that course text may have chosen.
      chromiumSandbox: true,
      headless: opts.headless ?? false,
      viewport: null,
      executablePath: process.env.MOODLE_STUDY_BROWSER || undefined,
    });

  let context: Awaited<ReturnType<typeof launch>>;
  try {
    context = await launch('chrome');
  } catch (chromeErr) {
    try {
      context = await launch('msedge');
    } catch {
      removeProfile(profile);
      throw new ReasonError('no-browser', 
        `Could not start Google Chrome or Microsoft Edge (${redact((chromeErr as Error).message.split('\n')[0] ?? '')}). ` +
          'Install one of them, or sign in from a terminal (run "moodle-study-mcp help" to see how).',
      );
    }
  }

  try {
    const page = context.pages()[0] ?? (await context.newPage());
    // One deadline for the site check and the sign-in together.
    const deadline = Date.now() + timeoutMs;
    if (opts.confirmHost) await confirmInBrowser(page, context, opts, timeoutMs);
    const cdp = await context.newCDPSession(page);
    await cdp.send('Fetch.enable', { patterns: [{ urlPattern: `${origin}/*`, resourceType: 'Document', requestStage: 'Response' }] });

    const launchAddress = launchUrl(opts.wwwroot, passport);
    const pasteHint = opts.viaLoginPage
      ? ' If this keeps happening, sign in with a token instead: run "moodle-study-mcp login --paste" in a terminal.'
      : '';
    // Only launch.php of the added site may give the app link. That site can send the student on to
    // another Moodle; the token that one issues belongs to it and must not go to the added site.
    // http or https, and a doubled slash, are spellings of the same address.
    const plain = (u: string) => u.replace(/^http:/i, 'https:').replace(/(?<!:)\/{2,}/g, '/');
    const fromThisSite = (url: string | null) => url !== null && isLaunchPhpUrl(plain(url), plain(opts.wwwroot));
    const otherSite = () =>
      new ReasonError(
        'launch-link-other-site',
        `The sign-in ended on a different site, not on ${opts.wwwroot}, so its token was not used. Make sure that ${opts.wwwroot} is the address of the Moodle site.`,
      );
    const captured = new Promise<string>((resolve, reject) => {
      cdp.on('Fetch.requestPaused', async (event) => {
        const headers = event.responseHeaders ?? [];
        const location = headers.find((h) => h.name.toLowerCase() === 'location')?.value;
        const status = event.responseStatusCode ?? 0;
        if (location && APP_LAUNCH.test(location)) {
          if (fromThisSite(event.request.url)) resolve(location);
          else reject(otherSite());
          await cdp.send('Fetch.failRequest', { requestId: event.requestId, errorReason: 'Aborted' }).catch(() => {});
        } else if (opts.viaLoginPage && location && status >= 300 && status < 400 && isTestSessionUrl(event.request.url, opts.wwwroot)) {
          // Login just completed: go to launch.php before any page renders and clears justloggedin.
          const rewritten = headers.map((h) => (h.name.toLowerCase() === 'location' ? { name: h.name, value: launchAddress } : h));
          await cdp
            .send('Fetch.fulfillRequest', { requestId: event.requestId, responseCode: status, responseHeaders: rewritten, body: '' })
            .catch(() => cdp.send('Fetch.continueRequest', { requestId: event.requestId }).catch(() => {}));
        } else {
          await cdp.send('Fetch.continueRequest', { requestId: event.requestId }).catch(() => {});
          if (opts.viaLoginPage && status === 200 && isLaunchPhpUrl(event.request.url, opts.wwwroot)) {
            // Only an error page comes back as 200 here: a step after sign-in cleared justloggedin.
            reject(
              new ReasonError(
                'login-step-after-sign-in',
                'Moodle showed a step after sign-in (for example a site policy or a password change), so it would not hand over the app sign-in. ' +
                  'Finish that step in the browser if it is still open, then run login again.' +
                  pasteHint,
              ),
            );
          }
        }
      });
      // HTML variant (iOS user agent or confirmed=1): the page clicks a #launchapp link.
      page.on('request', (req) => {
        if (!APP_LAUNCH.test(req.url())) return;
        if (fromThisSite(issuerOf(req))) resolve(req.url());
        else reject(otherSite());
      });
      context.on('close', () => reject(new ReasonError('login-browser-closed', `The browser was closed before the login finished.${pasteHint}`)));
      const timer = setTimeout(
        () => reject(new ReasonError('login-timeout', `Login not completed within ${formatDuration(timeoutMs)}.${pasteHint}`)),
        Math.max(0, deadline - Date.now()),
      );
      timer.unref();
      opts.signal?.addEventListener('abort', () => reject(new ReasonError('login-cancelled', 'Login cancelled.')), { once: true });
    });

    // Awaited below; until then a rejection (browser closed, cancel, timeout) must not count as
    // unhandled, which would end the server process. Invariant: nothing between here and
    // `await captured` may throw, or a capture error would be dropped.
    let settled = false;
    let contextClosed = false;
    context.on('close', () => (contextClosed = true));
    const done = captured.then(
      () => void (settled = true),
      () => void (settled = true),
    );

    if (opts.viaLoginPage) {
      // Layer 1: shares the context's cookie jar; the page itself never shows the error. Best effort,
      // cut at LAUNCH_PREFETCH_TIMEOUT_MS, and not waited for once the sign-in has ended (time out,
      // cancel, browser closed); closing the context in `finally` then ends it. Never rejects.
      const started = Date.now();
      const prefetch = context.request
        .get(launchAddress, { maxRedirects: 0, failOnStatusCode: false, timeout: LAUNCH_PREFETCH_TIMEOUT_MS })
        .then(
          (r) => r.dispose().catch(() => {}),
          (err: Error) => {
            // At the deadline the request may time out just before the capture promise settles.
            if (!settled && !contextClosed && Date.now() < deadline - 100) {
              log('warn', `login: background launch.php request failed after ${Date.now() - started} ms (${err.name}); continuing`);
            }
          },
        );
      await Promise.race([prefetch, done]);
    }
    if (settled || contextClosed) return decodeAppToken(await captured, [opts.wwwroot, ...(opts.altWwwroots ?? [])], passport);
    const start = opts.viaLoginPage
      ? page.goto(`${opts.wwwroot}/login/index.php`, { timeout: 0, referer: launchAddress })
      : page.goto(launchAddress, { timeout: 0 });
    start.catch(() => {
      /* navigation to the app scheme is aborted on purpose */
    });
    log('info', `login: browser opened for ${opts.wwwroot}; waiting for the user to sign in`);

    const location = await captured;
    return decodeAppToken(location, [opts.wwwroot, ...(opts.altWwwroots ?? [])], passport);
  } finally {
    await context.close().catch(() => {});
    removeProfile(profile);
  }
}

type LoginPage = Awaited<ReturnType<Awaited<ReturnType<typeof import('playwright-core')['chromium']['launchPersistentContext']>>['newPage']>>;
type LoginContext = Awaited<ReturnType<typeof import('playwright-core')['chromium']['launchPersistentContext']>>;

/**
 * Shows the local site check page and resolves only when the student clicks "Yes, continue". The page
 * records the choice in its own DOM; nothing is exposed to the pages that load after it.
 */
async function confirmInBrowser(page: LoginPage, context: LoginContext, opts: BrowserLoginOptions, timeoutMs: number): Promise<void> {
  const host = opts.confirmHost!;
  // After a deliberate "No" the assistant must not push: an injected prompt would use that to nag.
  const refused = (how: 'no' | 'unanswered' = 'unanswered') =>
    new ReasonError(
      'login-not-confirmed',
      how === 'no'
        ? `The student clicked "No, close" for ${host}, so the browser did not open it. Do not call login for this site again unless the student asks for it.`
        : `The student did not confirm ${host} in the browser (no answer, or the window was closed), so the browser did not open it. Call login again only if the student asks for it.`,
    );
  await page.setContent(confirmPageHtml(host));
  log('info', 'login: waiting for the student to confirm the site in the browser');
  if (opts.confirmClick) await page.click(`#${opts.confirmClick}`);
  const stop = new Promise<never>((_resolve, reject) => {
    context.on('close', () => reject(refused()));
    opts.signal?.addEventListener('abort', () => reject(new ReasonError('login-cancelled', 'Login cancelled.')), { once: true });
  });
  stop.catch(() => {});
  const choice = await Promise.race([
    page
      .waitForFunction(() => document.documentElement.dataset.choice, undefined, { timeout: timeoutMs, polling: 200 })
      .then((h) => h.jsonValue() as Promise<string>),
    stop,
  ]).catch((err: Error) => {
    if (err instanceof ReasonError) throw err;
    throw refused(); // timeout, or the page went away
  });
  if (choice !== 'yes') throw refused('no');
}
