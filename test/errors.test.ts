import { describe, expect, it } from 'vitest';
import { ReasonError, errorReason } from '../src/errors.js';
import { FileGoneError, HttpError, MoodleError } from '../src/moodle/errors.js';

describe('errorReason (name-free log reason)', () => {
  it('gives a ReasonError its slug, never its message', () => {
    expect(errorReason(new ReasonError('file-not-listed', 'No file named "secret notes.pdf"'))).toBe('file-not-listed');
  });

  it('gives error classes, Moodle errorcodes and HTTP statuses', () => {
    expect(errorReason(new MoodleError('invalidparameter', 'Invalid parameter value detected'))).toBe('MoodleError invalidparameter');
    expect(errorReason(new MoodleError('weird code with "quotes"', 'x'))).toBe('MoodleError other');
    expect(errorReason(new HttpError(503, 'HTTP 503'))).toBe('HttpError 503');
    expect(errorReason(new FileGoneError())).toBe('FileGoneError');
  });

  it('gives Node system codes, not the path in the message', () => {
    const err = Object.assign(new Error("EACCES: permission denied, open '/Users/x/Downloads/secret.pdf'"), { code: 'EACCES' });
    expect(errorReason(err)).toBe('system EACCES');
  });

  it('falls back to "unclassified" for plain errors and odd values', () => {
    expect(errorReason(new Error('anything at all'))).toBe('unclassified');
    expect(errorReason('a string')).toBe('non-error');
    expect(errorReason(new ReasonError('bad slug with spaces', 'x'))).toBe('unclassified');
  });
});
