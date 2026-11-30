import crypto from 'node:crypto';
import { ReasonError } from '../errors.js';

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
 * Decodes `<scheme>://token=<base64(md5(wwwroot+passport):::token[:::privatetoken])>` and checks
 * the signature against every wwwroot form the site reports. The private token is discarded.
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
