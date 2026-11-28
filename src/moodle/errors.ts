import { redact } from '../redact.js';

export class MoodleError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(redact(message));
    this.name = 'MoodleError';
  }
}

/** Token deleted, unknown or expired. Never retried; the user must log in again. */
export class AuthExpiredError extends Error {
  constructor(readonly site: string) {
    super(`Session expired or token rejected on ${site}. Log in again (login tool, or "moodle-study-mcp login").`);
    this.name = 'AuthExpiredError';
  }
}

export class NotAllowedError extends Error {
  constructor(fn: string) {
    super(`Refused: "${fn}" is not on the read-only allow-list.`);
    this.name = 'NotAllowedError';
  }
}

export class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(redact(message));
    this.name = 'HttpError';
  }
}

export class NotSignedInError extends Error {
  constructor(readonly site: string) {
    super(`Not signed in to ${site}. Use the login tool, or run "moodle-study-mcp login --site ${site}" in a terminal.`);
    this.name = 'NotSignedInError';
  }
}

/** The listing named a file Moodle no longer serves (HTTP 404). */
export class FileGoneError extends Error {
  constructor() {
    super('The file is no longer available on Moodle. List the item again (refresh: true) to see its current files.');
    this.name = 'FileGoneError';
  }
}

export class FileTooLargeError extends Error {
  constructor(
    readonly bytes: number,
    readonly maxBytes: number,
  ) {
    super(`The file is larger than the ${Math.round(maxBytes / 1_048_576)} MB limit; nothing was saved.`);
    this.name = 'FileTooLargeError';
  }
}
