/**
 * Post-processing of raw PDF page text (pure functions, main thread).
 * Code points are written as escapes on purpose: several are invisible combining marks.
 */

/** Spacing accents that LaTeX-made PDFs emit as a separate character before the base letter. */
const SPACING_TO_COMBINING: Record<string, string> = {
  '\u00b4': '\u0301', // acute
  '\u02ca': '\u0301', // modifier letter acute
  '\u02cb': '\u0300', // modifier letter grave (not "`": code listings use backticks)
  '\u00a8': '\u0308', // diaeresis
  '\u02c6': '\u0302', // modifier letter circumflex
  '\u02dc': '\u0303', // small tilde
};
/**
 * Vowels only (and n under a tilde): "Don\u00b4t" or "it\u00b4s" typed on a Spanish keyboard must stay.
 * \u0131 is the dotless i that LaTeX puts under an accent.
 */
const PAIR = /([\u00b4\u02ca\u02cb\u00a8\u02c6])([AEIOUaeiou\u0131])|(\u02dc)([Nn])/g;
const PRECOMPOSED = /[\u00c0-\u00d6\u00d8-\u00f6\u00f8-\u00ff]/g;

/**
 * LaTeX PDFs often give "\u00b4o" for "\u00f3" (campus census: 63 of 259 files, every accent split). The
 * recombination is applied per document, and only when split pairs outnumber ready-made accented
 * letters: in an ordinary document a stray "\u00b4" (e.g. "l\u00b4aula" typed for "l'aula") must stay.
 */
export function recombineAccents(pages: string[]): string[] {
  let pairs = 0;
  let precomposed = 0;
  for (const p of pages) {
    pairs += (p.match(PAIR) ?? []).length;
    precomposed += (p.match(PRECOMPOSED) ?? []).length;
  }
  if (pairs < 3 || precomposed >= pairs) return pages;
  return pages.map((p) =>
    p
      .replace(PAIR, (_m, accent: string | undefined, vowel: string | undefined, tilde: string | undefined, n: string | undefined) =>
        accent ? (vowel === '\u0131' ? 'i' : vowel!) + SPACING_TO_COMBINING[accent] : n! + SPACING_TO_COMBINING[tilde!],
      )
      // A cedilla follows its letter: "c\u00b8" becomes "\u00e7".
      .replace(/([cC])\u00b8/g, '$1\u0327')
      .normalize('NFC'),
  );
}

/** Spaces collapsed, lines trimmed, at most one blank line; NFC so "o" + U+0301 reads as one letter. */
export function cleanPage(text: string): string {
  return text
    .normalize('NFC')
    .replace(/[^\S\n]+/g, ' ')
    .replace(/ ?\n ?/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/**
 * More than 10 % undecodable characters (U+FFFD, control codes), or more than 30 % private-use
 * glyphs. Maths fonts use private-use code points legitimately, hence the higher bar.
 */
export function isGarbled(text: string): boolean {
  const chars = text.replace(/\s+/g, '');
  if (chars.length < 30) return false;
  const bad = (chars.match(/[\ufffd\u0000-\u0008\u000B\u000C\u000E-\u001F]/g) ?? []).length;
  const pua = (chars.match(/[\ue000-\uf8ff]/gu) ?? []).length;
  return bad / chars.length > 0.1 || pua / chars.length > 0.3;
}
