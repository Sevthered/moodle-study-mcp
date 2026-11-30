/**
 * Masks secrets by shape. Applied to every log line and every error message that can reach
 * the user or the model. It cannot catch personal data (names have no shape), so never log
 * free page text or raw API fields — log allow-listed fields only.
 */

/** A base64 run long enough to be an app-launch payload: base64(md5:::token[:::privatetoken]). */
const BASE64_RUN = /[A-Za-z0-9+/]{40,}={0,2}/g;

function isLaunchPayload(candidate: string): boolean {
  try {
    return Buffer.from(candidate, 'base64').toString('latin1').includes(':::');
  } catch {
    return false;
  }
}

const PATTERNS: Array<[RegExp, string]> = [
  // The scheme is anchored and at most 31 characters: an unanchored [a-z][a-z0-9+.-]* rescans a long
  // run of letters from every position (quadratic: 5 s on 40k characters of course text).
  [/(?<![a-z0-9+.-])[a-z][a-z0-9+.-]{0,30}:\/\/token=[A-Za-z0-9+/=%_-]+/gi, '[app-launch-url]'],
  // URL-encoded launch URL, e.g. inside a query string: moodlemobile%3A%2F%2Ftoken%3D…
  [/(?<![a-z0-9+.-])[a-z][a-z0-9+.-]{0,30}%3A%2F%2Ftoken%3D[A-Za-z0-9+/=%_-]+/gi, '[app-launch-url]'],
  [/\b(wstoken|token|privatetoken|ticket|passport|code|state|SAMLResponse|SAMLRequest)=[^&\s"']+/gi, '$1=[redacted]'],
  // Tokens (32) and private tokens (64) are letters and digits; any run of 32+ is masked.
  // Lookarounds, not \b: "_" is a word character, so \b misses a token glued to an underscore.
  [/(?<![A-Za-z0-9])[A-Za-z0-9]{32,}(?![A-Za-z0-9])/g, '[secret]'],
];

export function redact(text: string): string {
  let out = text.replace(BASE64_RUN, (m) => (isLaunchPayload(m) ? '[app-launch-payload]' : m));
  for (const [re, repl] of PATTERNS) out = out.replace(re, repl);
  return out;
}

/**
 * Masks only unambiguous secret shapes in tool output (D5 safety net). Narrower than redact(): course
 * text is study material, so a long hash or "code=5" in a programming file must come through intact.
 */
export function redactOutput(text: string): string {
  return text
    .replace(PATTERNS[0]![0], '[app-launch-url]')
    .replace(PATTERNS[1]![0], '[app-launch-url]')
    .replace(BASE64_RUN, (m) => (isLaunchPayload(m) ? '[app-launch-payload]' : m))
    // A token or private token as a URL query parameter.
    .replace(/([?&](?:amp;)?)(wstoken|token|privatetoken)=[^&\s"'<>)\]]+/gi, '$1$2=[redacted]')
    // tokenpluginfile.php/<user private access key>/…: the plain path opens in a signed-in browser.
    .replace(/\/tokenpluginfile\.php\/[A-Za-z0-9]+\//g, '/pluginfile.php/')
    .replace(/%2Ftokenpluginfile\.php%2F[A-Za-z0-9]+%2F/gi, '%2Fpluginfile.php%2F');
}

/** True if a value looks like a Moodle token, a private token, or an app-launch URL or payload. */
export function looksLikeSecret(value: string): boolean {
  if (/(?<![A-Za-z0-9])[A-Za-z0-9]{32,}(?![A-Za-z0-9])/.test(value)) return true;
  if (/:\/\/token=/i.test(value) || /%3A%2F%2Ftoken%3D/i.test(value)) return true;
  return (value.match(BASE64_RUN) ?? []).some(isLaunchPayload);
}
