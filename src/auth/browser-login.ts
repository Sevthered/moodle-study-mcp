import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { decodeAppToken, launchUrl, newPassport } from './apptoken.js';
import { log } from '../log.js';
import { redact } from '../redact.js';
import { ReasonError } from '../errors.js';

export interface BrowserLoginOptions {
  wwwroot: string;
  /** Extra signature bases the site reports (httpswwwroot). */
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
}

const APP_LAUNCH = /^[a-z][a-z0-9+.-]*:\/\/token=/i;
const PROFILE_PREFIX = 'moodle-study-login-';
/** Leftover profiles older than this are swept on the next login (a live login lasts ≤ timeoutMs). */
const STALE_PROFILE_MS = 6 * 60 * 60_000;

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
    const cdp = await context.newCDPSession(page);
    await cdp.send('Fetch.enable', { patterns: [{ urlPattern: `${origin}/*`, resourceType: 'Document', requestStage: 'Response' }] });

    const launchAddress = launchUrl(opts.wwwroot, passport);
    const pasteHint = opts.viaLoginPage
      ? ' If this keeps happening, sign in with a token instead: run "moodle-study-mcp login --paste" in a terminal.'
      : '';
    const captured = new Promise<string>((resolve, reject) => {
      cdp.on('Fetch.requestPaused', async (event) => {
        const headers = event.responseHeaders ?? [];
        const location = headers.find((h) => h.name.toLowerCase() === 'location')?.value;
        const status = event.responseStatusCode ?? 0;
        if (location && APP_LAUNCH.test(location)) {
          resolve(location);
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
              new Error(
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
        if (APP_LAUNCH.test(req.url())) resolve(req.url());
      });
      context.on('close', () => reject(new Error(`The browser was closed before the login finished.${pasteHint}`)));
      const timer = setTimeout(() => reject(new Error(`Login not completed within ${Math.round(timeoutMs / 60_000)} minutes.${pasteHint}`)), timeoutMs);
      timer.unref();
      opts.signal?.addEventListener('abort', () => reject(new Error('Login cancelled.')), { once: true });
    });

    if (opts.viaLoginPage) {
      // Layer 1: shares the context's cookie jar; the page itself never shows the error.
      await context.request.get(launchAddress, { maxRedirects: 0, failOnStatusCode: false, timeout: 30_000 }).then(
        (r) => r.dispose(),
        () => {},
      );
    }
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
