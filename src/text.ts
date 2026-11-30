/** Text and date helpers for tool output. Moodle text fields are HTML written by teachers. */

const NAMED: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ndash: '–', mdash: '—', hellip: '…' };

function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
    if (e[0] === '#') {
      const code = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : m;
    }
    return NAMED[e.toLowerCase()] ?? m;
  });
}

const stripTags = (s: string) => s.replace(/<[^>]*>/g, '');

/** HTML → plain text with light Markdown: links kept as "text (url)", lists as "- ", images as alt text. */
export function htmlToText(html: unknown): string {
  if (typeof html !== 'string' || html === '') return '';
  let s = html
    .replace(/<(script|style)\b[\s\S]*?<\/\1\s*>/gi, '')
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<a\b[^>]*?href\s*=\s*(["'])(.*?)\1[^>]*>([\s\S]*?)<\/a\s*>/gi, (_m, _q, href: string, inner: string) => {
      const label = decodeEntities(stripTags(inner)).trim();
      // Moodle rewrites embedded files to the token-only web-service path; the plain path opens in a signed-in browser.
      const url = decodeEntities(href).trim().replace('/webservice/pluginfile.php/', '/pluginfile.php/').replace(/\/tokenpluginfile\.php\/[A-Za-z0-9]+\//, '/pluginfile.php/');
      return label && label !== url ? `${label} (${url})` : url;
    })
    .replace(/<img\b[^>]*?alt\s*=\s*(["'])(.*?)\1[^>]*>/gi, (_m, _q, alt: string) => (alt.trim() ? `[image: ${alt.trim()}]` : ''))
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<li\b[^>]*>/gi, '\n- ')
    .replace(/<\/li\s*>/gi, '')
    .replace(/<\/?(p|div|h[1-6]|ul|ol|tr|table|blockquote|pre|section|article)\b[^>]*>/gi, '\n')
    .replace(/<\/t[dh]\s*>/gi, ' | ');
  s = decodeEntities(stripTags(s));
  return s
    .replace(/[ \t\u00a0]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** Cuts text to max characters and says so, so the model knows there is more. */
export function clip(text: string, max: number): string {
  if (text.length <= max) return text;
  return `${text.slice(0, max).trimEnd()} … [truncated, ${text.length} characters in total]`;
}

/** Unix seconds → local ISO 8601 with offset, minute precision (e.g. 2026-12-01T23:59+01:00). Null for 0/absent. */
export function isoLocal(seconds: unknown): string | null {
  if (typeof seconds !== 'number' || !Number.isFinite(seconds) || seconds <= 0) return null;
  const d = new Date(seconds * 1000);
  const off = -d.getTimezoneOffset();
  const pad = (n: number) => String(Math.trunc(Math.abs(n))).padStart(2, '0');
  const local = new Date(d.getTime() + off * 60_000).toISOString().slice(0, 16);
  return `${local}${off >= 0 ? '+' : '-'}${pad(off / 60)}:${pad(off % 60)}`;
}

/** "in 3 days", "5 hours ago" — models misread raw epochs. */
export function relative(seconds: number, now = Date.now()): string {
  const diff = seconds * 1000 - now;
  const abs = Math.abs(diff);
  const units: Array<[string, number]> = [
    ['day', 86_400_000],
    ['hour', 3_600_000],
    ['minute', 60_000],
  ];
  for (const [unit, ms] of units) {
    if (abs >= ms) {
      const n = Math.round(abs / ms);
      const span = `${n} ${unit}${n === 1 ? '' : 's'}`;
      return diff >= 0 ? `in ${span}` : `${span} ago`;
    }
  }
  return 'now';
}
