import crypto from 'node:crypto';
import { ReasonError } from '../errors.js';
import { normalizeWwwroot } from '../config/sites.js';

const TOKEN_RE = /^[a-zA-Z0-9]{32}$/;

/** Shape of a Moodle web-service token: 32 letters and digits. */
export function isMoodleToken(value: string): boolean {
  return TOKEN_RE.test(value);
}

export function newPassport(): string {
  return crypto.randomBytes(16).toString('hex');
}

export function launchUrl(wwwroot: string, passport: string, confirmed = false): string {
  const q = new URLSearchParams({ service: 'moodle_mobile_app', passport, urlscheme: 'moodlemobile' });
  if (confirmed) q.set('confirmed', '1');
  return `${wwwroot}/admin/tool/mobile/launch.php?${q.toString()}`;
}

/**
 * The addresses that may sign an app link for the site stored at `wwwroot`: that address, and the
 * site's own spelling of it from its public config (http, letter case, a trailing slash). The public
 * config is only the site's claim: a different address in it is dropped, or a site could pass off a
 * link that another Moodle issued as its own and be sent that Moodle's token.
 */
export function signatureBases(wwwroot: string, reported: Array<string | undefined>): string[] {
  const https = (address: string) => normalizeWwwroot(address.replace(/^http:/i, 'https:'));
  const same = (address: string) => {
    try {
      return https(address) === https(wwwroot);
    } catch {
      return false;
    }
  };
  return [wwwroot, ...reported.filter((r): r is string => typeof r === 'string' && same(r))];
}

/**
 * Decodes `<scheme>://token=<base64(md5(wwwroot+passport):::token[:::privatetoken])>` and checks
 * the signature against every address in `wwwroots` (see signatureBases). The private token is
 * discarded. The signature has no separator between address and passport, so it cannot tell this site
 * from one whose address it starts with; the browser sign-in also checks which page opened the link.
 */
export function decodeAppToken(launch: string, wwwroots: string[], passport: string): string {
  const m = /^[a-z][a-z0-9+.-]*:\/\/token=(.+)$/i.exec(launch.trim());
  if (!m) throw new ReasonError('bad-launch-url', 'Not a Moodle app-launch URL (expected <scheme>://token=…).');
  let decoded: string;
  try {
    decoded = Buffer.from(decodeURIComponent(m[1]!), 'base64').toString('utf8');
  } catch {
    throw new ReasonError('bad-launch-url', 'The app-launch URL is not valid base64.');
  }
  const [signature, token] = decoded.split(':::');
  const expected = wwwroots.filter(Boolean).map((w) => crypto.createHash('md5').update(w + passport).digest('hex'));
  if (!signature || !expected.includes(signature)) {
    throw new ReasonError('launch-signature-mismatch', 'Signature check failed: this launch URL was not issued for this site and login attempt.');
  }
  if (!token || !TOKEN_RE.test(token)) throw new ReasonError('bad-launch-url', 'The app-launch URL does not carry a valid token.');
  return token;
}
