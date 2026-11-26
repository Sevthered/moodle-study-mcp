import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { decodeAppToken, launchUrl, newPassport } from './apptoken.js';
import { log } from '../log.js';
import { redact } from '../redact.js';

export interface BrowserLoginOptions {
  wwwroot: string;
  /** Extra signature bases the site reports (httpswwwroot). */
  altWwwroots?: string[];
  timeoutMs?: number;
  signal?: AbortSignal;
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

/**
 * Opens the user's installed Chrome (or Edge) with a throwaway profile at launch.php, lets the
 * user complete the institution's SSO, and captures the `moodlemobile://token=…` redirect with a
 * CDP Fetch hook at Response stage. `page.route` cannot do this: it only sees the first URL of a
 * redirect chain. The password never touches this process; the token is never logged.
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
      throw new Error(
        `Could not start Google Chrome or Microsoft Edge (${redact((chromeErr as Error).message.split('\n')[0] ?? '')}). ` +
          'Install one of them, or use the manual login: run "moodle-study-mcp login --manual" in a terminal.',
      );
    }
  }

  try {
    const page = context.pages()[0] ?? (await context.newPage());
    const cdp = await context.newCDPSession(page);
    await cdp.send('Fetch.enable', { patterns: [{ urlPattern: `${origin}/*`, resourceType: 'Document', requestStage: 'Response' }] });

    const captured = new Promise<string>((resolve, reject) => {
      cdp.on('Fetch.requestPaused', async (event) => {
        const location = event.responseHeaders?.find((h) => h.name.toLowerCase() === 'location')?.value;
        if (location && APP_LAUNCH.test(location)) {
          resolve(location);
          await cdp.send('Fetch.failRequest', { requestId: event.requestId, errorReason: 'Aborted' }).catch(() => {});
        } else {
          await cdp.send('Fetch.continueRequest', { requestId: event.requestId }).catch(() => {});
        }
      });
      // HTML variant (iOS user agent or confirmed=1): the page clicks a #launchapp link.
      page.on('request', (req) => {
        if (APP_LAUNCH.test(req.url())) resolve(req.url());
      });
      context.on('close', () => reject(new Error('The browser was closed before the login finished.')));
      const timer = setTimeout(() => reject(new Error(`Login not completed within ${Math.round(timeoutMs / 60_000)} minutes.`)), timeoutMs);
      timer.unref();
      opts.signal?.addEventListener('abort', () => reject(new Error('Login cancelled.')), { once: true });
    });

    page.goto(launchUrl(opts.wwwroot, passport), { timeout: 0 }).catch(() => {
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
