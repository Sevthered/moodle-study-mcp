import { HttpError, MoodleError } from './moodle/errors.js';

/**
 * An error for the user with a short, fixed reason slug. The message goes to the client and can
 * name course files or quote Moodle; the reason is all the log ever sees.
 */
export class ReasonError extends Error {
  constructor(
    readonly reason: string,
    message: string,
    /** The message quotes text from Moodle (course or file names, Moodle's own words). */
    readonly quotesSite = false,
  ) {
    super(message);
  }
}

const SLUG = /^[a-z0-9_]{1,40}$/i;
const SYSTEM_CODE = /^(E[A-Z0-9]{1,20}|ERR_[A-Z0-9_]{1,40})$/;

/**
 * A name-free reason for a failed tool call, for the log: a ReasonError's slug, an error class
 * (with Moodle's errorcode or the HTTP status), or a Node system code such as EACCES. Never the
 * message, which can carry file names, paths or Moodle text.
 */
export function errorReason(err: unknown): string {
  if (!(err instanceof Error)) return 'non-error';
  if (err instanceof ReasonError) return SLUG.test(err.reason.replaceAll('-', '_')) ? err.reason : 'unclassified';
  if (err instanceof MoodleError) return `MoodleError ${SLUG.test(err.code) ? err.code : 'other'}`;
  if (err instanceof HttpError) return `HttpError ${err.status}`;
  if (err.name !== 'Error' && SLUG.test(err.name)) return err.name;
  const code = (err as NodeJS.ErrnoException).code;
  if (typeof code === 'string' && SYSTEM_CODE.test(code)) return `system ${code}`;
  return 'unclassified';
}
