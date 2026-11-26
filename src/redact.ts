/**
 * Masks secrets by shape. Applied to every log line and every error message that can reach
 * the user or the model. It cannot catch personal data (names have no shape), so never log
 * free page text or raw API fields — log allow-listed fields only.
 */
const PATTERNS: Array<[RegExp, string]> = [
  [/[a-z][a-z0-9+.-]*:\/\/token=[A-Za-z0-9+/=%_-]+/gi, '[app-launch-url]'],
  [/\b(wstoken|token|privatetoken|ticket|passport|code|state|SAMLResponse|SAMLRequest)=[^&\s"']+/gi, '$1=[redacted]'],
  [/\b[a-f0-9]{32}\b/gi, '[hex32]'],
];

export function redact(text: string): string {
  let out = text;
  for (const [re, repl] of PATTERNS) out = out.replace(re, repl);
  return out;
}

/** True if a value looks like a Moodle token or an app-launch URL carrying one. */
export function looksLikeSecret(value: string): boolean {
  return /\b[a-zA-Z0-9]{32}\b/.test(value) || /:\/\/token=/i.test(value);
}
