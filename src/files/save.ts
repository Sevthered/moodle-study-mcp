import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import { constants } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { ReasonError } from '../errors.js';

/**
 * Saving a downloaded course file: a sanitised name inside the download folder, written to a
 * hidden .part file and published with a hard link so an existing file is never overwritten.
 */

const RESERVED = /^(con|prn|aux|nul|conin\$|conout\$|com[0-9¹²³]|lpt[0-9¹²³])$/i;
const MAX_NAME_BYTES = 180;

const EXT_BY_MIME: Record<string, string> = {
  'application/pdf': '.pdf',
  'application/zip': '.zip',
  'text/plain': '.txt',
  'image/png': '.png',
  'image/jpeg': '.jpg',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': '.docx',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation': '.pptx',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': '.xlsx',
};

/** Cuts a string to at most `max` UTF-8 bytes without splitting a character. */
function cutBytes(s: string, max: number): string {
  let out = '';
  let bytes = 0;
  for (const ch of s) {
    const n = Buffer.byteLength(ch);
    if (bytes + n > max) break;
    out += ch;
    bytes += n;
  }
  return out;
}

/**
 * One path segment, valid on both macOS and Windows (a synced folder stays valid on either): NFC,
 * no control or reserved characters, no trailing dots or spaces, no hidden files, no reserved
 * device names, at most 180 UTF-8 bytes with the extension kept. Empty → `fallback`.
 */
export function sanitiseSegment(name: string, fallback = 'file'): string {
  let s = name
    .normalize('NFC')
    // Control, reserved and invisible format characters (e.g. U+202E, which can disguise ".exe" as ".pdf").
    .replace(/[\u0000-\u001f\u007f<>:"/\\|?*\p{Cf}]/gu, '')
    .trim()
    .replace(/[. ]+$/, '');
  s = s.replace(/^\./, '_');
  if (!s) s = fallback;
  const dot = s.lastIndexOf('.');
  const ext = dot > 0 && Buffer.byteLength(s.slice(dot)) <= 16 ? s.slice(dot) : '';
  // Trailing dots and spaces come off first: Windows ignores them, so "CON .pdf" is the device CON.
  let stem = (ext ? s.slice(0, dot) : s).replace(/[. ]+$/, '') || '_';
  if (RESERVED.test(stem.split('.')[0]!.replace(/[. ]+$/, ''))) stem = `_${stem}`;
  stem = cutBytes(stem, MAX_NAME_BYTES - Buffer.byteLength(ext)).replace(/[. ]+$/, '') || '_';
  return stem + ext;
}

/** Moodle's file name (with any folder sub-path) → sanitised relative segments, file last. */
export function sanitiseRelative(name: string, mimetype: string | null): string[] {
  const parts = name.split('/').filter((p) => p !== '' && p !== '.' && p !== '..');
  const file = parts.pop() ?? '';
  const fallback = `file${(mimetype && EXT_BY_MIME[mimetype]) ?? ''}`;
  return [...parts.map((p) => sanitiseSegment(p, '_')), sanitiseSegment(file, fallback)];
}

function inside(root: string, p: string): boolean {
  const rel = path.relative(root, p);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

function numbered(name: string, n: number): string {
  if (n === 0) return name;
  const dot = name.lastIndexOf('.');
  return dot > 0 ? `${name.slice(0, dot)} (${n})${name.slice(dot)}` : `${name} (${n})`;
}

export interface SaveRequest {
  /** Download folder (absolute). */
  root: string;
  /** Create `root` if missing: only for our own default folder. */
  createRoot: boolean;
  /** Path segments under `root`, as given by Moodle (course name, folder sub-path, file name). */
  segments: { course: string; file: string; mimetype: string | null };
  /** Moodle's size and timemodified (seconds), when listed. */
  size: number | null;
  modified: number | null;
  /** Site origin, for the "downloaded from the internet" mark. Never the file URL. */
  origin: string;
  /** Streams the body to `write`; resolves with the byte count. */
  fetch: (write: (chunk: Uint8Array) => Promise<void>) => Promise<{ bytes: number }>;
}

export interface SaveResult {
  path: string;
  bytes: number;
  already: boolean;
}

const LINK_UNSUPPORTED = new Set(['EPERM', 'ENOTSUP', 'EOPNOTSUPP', 'ENOSYS', 'EXDEV', 'EINVAL']);
const OUTSIDE = 'Refused: the file would be saved outside the download folder.';

/**
 * Creates `segments` under `root` one level at a time. Each level must be a real folder, never a
 * symlink, so nothing — not even an empty folder — is created outside the download folder.
 */
async function makeDirs(root: string, segments: string[], created: string[]): Promise<string> {
  let dir = root;
  for (const seg of segments) {
    const next = path.resolve(dir, seg);
    if (path.dirname(next) !== dir || !inside(root, next)) throw new ReasonError('outside-download-folder', OUTSIDE);
    try {
      await fs.mkdir(next);
      created.push(next);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
    }
    const st = await fs.lstat(next);
    if (st.isSymbolicLink() || !st.isDirectory()) throw new ReasonError('outside-download-folder', OUTSIDE);
    dir = next;
  }
  return dir;
}

async function statOrNull(p: string) {
  try {
    return await fs.stat(p);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw err;
  }
}

export async function saveDownload(req: SaveRequest): Promise<SaveResult> {
  // ---- folder --------------------------------------------------------------------------------
  if (req.createRoot) await fs.mkdir(req.root, { recursive: true });
  const rootStat = await statOrNull(req.root);
  if (!rootStat?.isDirectory()) {
    throw new ReasonError('download-folder-missing', 'The download folder set in the extension settings does not exist. Create it, or choose another one.');
  }
  const root = await fs.realpath(req.root);
  const rel = [sanitiseSegment(req.segments.course, 'course'), ...sanitiseRelative(req.segments.file, req.segments.mimetype)];
  const name = rel.pop()!;
  const created: string[] = [];
  try {
    return await saveInto(req, await makeDirs(root, rel, created), name);
  } catch (err) {
    // A failed download leaves no empty folders behind (only the ones this call created).
    for (const d of created.reverse()) await fs.rmdir(d).catch(() => {});
    throw err;
  }
}

async function saveInto(req: SaveRequest, dir: string, name: string): Promise<SaveResult> {

  // ---- already downloaded? -------------------------------------------------------------------
  for (let n = 0; n < 100; n++) {
    const existing = path.join(dir, numbered(name, n));
    const st = await statOrNull(existing);
    if (!st) break;
    if (st.isFile() && req.size !== null && st.size === req.size && (req.modified === null || req.modified <= st.mtimeMs / 1000 + 1)) {
      return { path: existing, bytes: st.size, already: true };
    }
  }

  // ---- write a hidden part file --------------------------------------------------------------
  const part = path.join(dir, `.${crypto.randomBytes(6).toString('hex')}.part`);
  const fh = await fs.open(part, 'wx');
  let bytes = 0;
  try {
    ({ bytes } = await req.fetch(async (chunk) => {
      if (req.size !== null && bytes + chunk.byteLength > req.size) {
        throw new ReasonError('size-mismatch', 'Moodle sent more data than the file size it listed; nothing was saved.');
      }
      bytes += chunk.byteLength;
      await fh.write(chunk);
    }));
    await fh.sync();
  } catch (err) {
    await fh.close().catch(() => {});
    await fs.rm(part, { force: true });
    throw err;
  }
  await fh.close();

  // ---- publish without overwriting -----------------------------------------------------------
  let final: string | null = null;
  try {
    for (let n = 0; n < 100 && final === null; n++) {
      const candidate = path.join(dir, numbered(name, n));
      try {
        await fs.link(part, candidate);
        final = candidate;
      } catch (err) {
        const code = (err as NodeJS.ErrnoException).code ?? '';
        if (code === 'EEXIST') continue;
        if (!LINK_UNSUPPORTED.has(code)) throw err;
        // FAT/exFAT and some network shares have no hard links: an exclusive copy (never rename,
        // which replaces an existing file).
        try {
          await fs.copyFile(part, candidate, constants.COPYFILE_EXCL);
        } catch (copyErr) {
          if ((copyErr as NodeJS.ErrnoException).code === 'EEXIST') continue;
          throw copyErr;
        }
        final = candidate;
      }
    }
  } finally {
    await fs.rm(part, { force: true });
  }
  if (final === null) throw new ReasonError('name-collisions', 'Too many files with that name in the download folder; nothing was saved.');
  await markFromInternet(final, req.origin);
  // Last: on Windows, writing the Zone.Identifier stream above sets the file's modified time to now.
  if (req.modified !== null) await fs.utimes(final, req.modified, req.modified).catch(() => {});
  return { path: final, bytes, already: false };
}

/**
 * Best effort: mark the file as downloaded from the internet, so Office opens course documents in
 * Protected View as it would after a browser download. Failures are ignored.
 */
async function markFromInternet(file: string, origin: string): Promise<void> {
  try {
    if (process.platform === 'darwin') {
      const value = `0081;${Math.floor(Date.now() / 1000).toString(16)};Moodle Study;`;
      await new Promise<void>((resolve) => execFile('/usr/bin/xattr', ['-w', 'com.apple.quarantine', value, file], () => resolve()));
    } else if (process.platform === 'win32') {
      await fs.writeFile(`${file}:Zone.Identifier`, `[ZoneTransfer]\r\nZoneId=3\r\nHostUrl=${origin}\r\n`);
    }
  } catch {
    /* best effort */
  }
}
