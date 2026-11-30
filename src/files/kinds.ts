import path from 'node:path';
import type { DocKind } from './extract.js';
import { PAGE, type UnitName } from './paging.js';
import { ReasonError } from '../errors.js';

export const UNIT_NAMES: Record<DocKind, UnitName> = {
  pdf: PAGE,
  pptx: { one: 'slide', many: 'slides' },
  xlsx: { one: 'part', many: 'parts' },
  docx: { one: 'section', many: 'sections' },
  text: { one: 'section', many: 'sections' },
  zip: { one: 'part', many: 'parts' },
};

/** Plain-text formats common in courses: notes, data, LaTeX, and source code. */
const TEXT_EXT = new Set([
  'txt', 'text', 'md', 'markdown', 'csv', 'tsv', 'tex', 'bib', 'sty', 'cls', 'log', 'json', 'xml', 'yaml', 'yml', 'ini', 'cfg',
  'm', 'r', 'rmd', 'py', 'ipynb', 'jl', 'c', 'h', 'cpp', 'hpp', 'cc', 'java', 'js', 'ts', 'cs', 'go', 'rs', 'sql', 'sh', 'bat',
  'ps1', 'html', 'htm', 'css', 'f90', 'f', 'asm', 'vhd', 'vhdl', 'v', 'sv', 'dat', 'srt', 'vtt',
]);
const TEXT_MIME = /^text\/|^application\/(json|xml|x-tex|x-latex|x-sh|javascript|x-matlab|x-ipynb\+json)\b/;

/**
 * What read_file makes of a file, from its name first (Moodle's mimetype is often generic for
 * code), then its mimetype. Throws a clear refusal for formats read_file does not read.
 */
export function docKind(name: string, mimetype: string): DocKind {
  const ext = path.extname(name).slice(1).toLowerCase();
  if (ext === 'pdf' || mimetype === 'application/pdf') return 'pdf';
  if (['docx', 'docm', 'dotx'].includes(ext) || mimetype.includes('wordprocessingml')) return 'docx';
  if (['pptx', 'pptm', 'ppsx', 'potx'].includes(ext) || mimetype.includes('presentationml')) return 'pptx';
  if (['xlsx', 'xlsm', 'xltx'].includes(ext) || mimetype.includes('spreadsheetml')) return 'xlsx';
  if (['doc', 'xls', 'ppt', 'pps', 'rtf', 'odt', 'ods', 'odp'].includes(ext)) {
    throw new ReasonError('old-office-format', `read_file cannot read .${ext} files (an older or other office format). Use download_file and open it on the computer.`);
  }
  if (ext === 'zip' || mimetype === 'application/zip') return 'zip';
  if (TEXT_EXT.has(ext) || TEXT_MIME.test(mimetype)) return 'text';
  if (mimetype.startsWith('image/')) {
    throw new ReasonError('image-not-readable', 'read_file cannot read images yet. Use download_file, then drag the image into the chat.');
  }
  throw new ReasonError('unsupported-file-type', `read_file cannot read this kind of file (${ext ? `.${ext}` : mimetype || 'unknown type'}). Use download_file and open it on the computer.`);
}
