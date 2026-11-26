export type LoginMethod = 'paste' | 'manual' | 'browser';

export interface Preset {
  id: string;
  name: string;
  /** Builds the site URL for an academic year like "2026-27". */
  urlFor(year: string): string;
  /** Login methods this institution supports, overriding what typeoflogin alone implies. */
  loginMethods: LoginMethod[];
  note: string;
}

/** Academic year that is current on `date`; it rolls over on 1 September. */
export function currentAcademicYear(date = new Date()): string {
  const y = date.getFullYear();
  const start = date.getMonth() >= 8 ? y : y - 1;
  return `${start}-${String((start + 1) % 100).padStart(2, '0')}`;
}

export function isAcademicYear(value: string): boolean {
  const m = /^(\d{4})-(\d{2})$/.exec(value);
  return !!m && (Number(m[1]) + 1) % 100 === Number(m[2]);
}

export const PRESETS: Record<string, Preset> = {
  uab: {
    id: 'uab',
    name: 'UAB — Campus Virtual (e-aules)',
    urlFor: (year) => `https://e-aules.uab.cat/${year}`,
    // Security keys is hidden from students at UAB, so pasting a token is impossible there.
    loginMethods: ['browser', 'manual'],
    note: 'One Moodle site per academic year; each needs its own login.',
  },
};
