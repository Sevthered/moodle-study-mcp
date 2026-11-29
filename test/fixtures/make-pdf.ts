import crypto from 'node:crypto';
import { deflateSync } from 'node:zlib';

/**
 * Minimal real PDFs for tests (invented text only). Each page holds text lines, an image, or
 * nothing. Text is WinAnsi (Latin-1), so "´" (0xB4) followed by a letter reproduces what LaTeX
 * PDFs give for accented letters.
 */
export interface PageSpec {
  lines?: string[];
  /** The document's image; 'tiny' draws a 2x2 one instead (too small to be worth attaching). */
  image?: boolean | 'tiny';
  /** Lines of visible glyphs (bars) in a font without a character map: no text can be extracted. */
  gapLines?: number;
  /** Lines in that font of a glyph that draws nothing: classed as a gap, drawn blank. */
  emptyGapLines?: number;
  /** Lines of glyphs the font maps to U+0020 (as a CID font's space): a page of spaces. */
  spaceGlyphLines?: number;
  landscape?: boolean;
  fontSize?: number;
}

/** The PDF spec's public password padding (ISO 32000-1, 7.6.3.3), grouped so it is not token-shaped. */
const PAD = Buffer.from('28BF4E5E 4E758A41 64004E56 FFFA0108 2E2E00B6 D0683E80 2F0CA9FE 6453697A'.replace(/ /g, ''), 'hex');

function rc4(key: Buffer, data: Buffer): Buffer {
  const s = Array.from({ length: 256 }, (_, i) => i);
  for (let i = 0, j = 0; i < 256; i++) {
    j = (j + s[i]! + key[i % key.length]!) & 255;
    [s[i], s[j]] = [s[j]!, s[i]!];
  }
  const out = Buffer.alloc(data.length);
  for (let n = 0, i = 0, j = 0; n < data.length; n++) {
    i = (i + 1) & 255;
    j = (j + s[i]!) & 255;
    [s[i], s[j]] = [s[j]!, s[i]!];
    out[n] = data[n]! ^ s[(s[i]! + s[j]!) & 255]!;
  }
  return out;
}

const padded = (pw: string) => Buffer.concat([Buffer.from(pw, 'latin1'), PAD]).subarray(0, 32);
const md5 = (...b: Buffer[]) => crypto.createHash('md5').update(Buffer.concat(b)).digest();
const esc = (s: string) => s.replace(/[\\()]/g, (c) => `\\${c}`);

export function makePdf(pages: PageSpec[], opts: { userPassword?: string; imageSize?: [number, number]; imageMask?: boolean; smaskSide?: number } = {}): Buffer {
  const objs: Array<string | Buffer> = [];
  const add = (o: string | Buffer) => (objs.push(o), objs.length);
  const catalog = add('');
  const pagesObj = add('');
  const font = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>');
  // A stripe pattern ("scanned page"), 2x2 by default.
  const [iw, ih] = opts.imageSize ?? [2, 2];
  let pixels: Buffer;
  let dict: string;
  if (opts.imageMask) {
    // A 1-bit stencil mask, as monochrome scanners write: the drawing is only in which bits are set.
    const row = Math.ceil(iw / 8);
    pixels = Buffer.alloc(row * ih);
    for (let y = 0; y < ih; y++) for (let x = 0; x < iw; x++) if (((x >> 3) + (y >> 3)) % 2) pixels[y * row + (x >> 3)]! |= 0x80 >> (x & 7);
    dict = `/ImageMask true /BitsPerComponent 1`;
  } else {
    pixels = Buffer.alloc(iw * ih * 3);
    for (let y = 0; y < ih; y++) for (let x = 0; x < iw; x++) pixels.fill(((x >> 3) + (y >> 3)) % 2 ? 230 : 20, (y * iw + x) * 3, (y * iw + x) * 3 + 3);
    dict = `/ColorSpace /DeviceRGB /BitsPerComponent 8`;
  }
  // A soft mask far bigger than its image (review: memory a page drawing may take, outside the heap).
  if (opts.smaskSide) {
    const side = opts.smaskSide;
    const data = deflateSync(Buffer.alloc(side * side));
    dict += ` /SMask ${add(Buffer.concat([Buffer.from(`<< /Type /XObject /Subtype /Image /Width ${side} /Height ${side} /ColorSpace /DeviceGray /BitsPerComponent 8 /Filter /FlateDecode /Length ${data.length} >>\nstream\n`, 'latin1'), data, Buffer.from('\nendstream', 'latin1')]))} 0 R`;
  }
  const image = add(
    Buffer.concat([Buffer.from(`<< /Type /XObject /Subtype /Image /Width ${iw} /Height ${ih} ${dict} /Length ${pixels.length} >>\nstream\n`, 'latin1'), pixels, Buffer.from('\nendstream', 'latin1')]),
  );
  // Only documents that use it get the tiny image, so the other fixtures keep their bytes.
  const tiny = pages.some((p) => p.image === 'tiny')
    ? add(Buffer.concat([Buffer.from(`<< /Type /XObject /Subtype /Image /Width 2 /Height 2 /ColorSpace /DeviceRGB /BitsPerComponent 8 /Length 12 >>\nstream\n`, 'latin1'), Buffer.from([20, 20, 20, 230, 230, 230, 230, 230, 230, 20, 20, 20]), Buffer.from('\nendstream', 'latin1')]))
    : 0;
  // Type3 fonts with four bar-shaped glyphs (codes 1–4) and one that draws nothing (code 5).
  // F2 has no ToUnicode: pdf.js can only give the codes back (control characters), as with a font
  // without a character map. F3 maps every glyph to U+0020, like a CID font's space glyph (pdf.js
  // does not flag those as spaces).
  let gapFont = 0;
  let spaceFont = 0;
  if (pages.some((p) => p.gapLines || p.emptyGapLines || p.spaceGlyphLines)) {
    const stream = (body: string) => add(`<< /Length ${body.length} >>\nstream\n${body}\nendstream`);
    const procs = [1, 2, 3, 4].map((i) => stream(`600 0 0 0 500 700 d1\n0 0 ${40 + i * 80} ${150 + i * 150} re f`));
    procs.push(stream('600 0 0 0 500 700 d1'));
    const type3 = (extra: string) =>
      add(
        `<< /Type /Font /Subtype /Type3 /FontBBox [0 0 1000 1000] /FontMatrix [0.001 0 0 0.001 0 0] /CharProcs << ${procs.map((o, i) => `/g${i + 1} ${o} 0 R`).join(' ')} >> ` +
          `/Encoding << /Type /Encoding /Differences [1 /g1 /g2 /g3 /g4 /g5] >> /FirstChar 1 /LastChar 5 /Widths [600 600 600 600 600] /Resources << >>${extra} >>`,
      );
    gapFont = type3('');
    const cmap = stream(
      '/CIDInit /ProcSet findresource begin 12 dict begin begincmap /CMapName /Sp def 1 begincodespacerange <00> <FF> endcodespacerange ' +
        '5 beginbfchar <01> <0020> <02> <0020> <03> <0020> <04> <0020> <05> <0020> endbfchar endcmap CMapName currentdict /CMap defineresource pop end end',
    );
    spaceFont = type3(` /ToUnicode ${cmap} 0 R`);
  }
  const kids: number[] = [];
  for (const p of pages) {
    const [w, h] = p.landscape ? [842, 595] : [595, 842];
    const size = p.fontSize ?? 11;
    let ops = '';
    // pdf.js drops text below the page, so long pages get a tighter line spacing.
    const lines = p.lines ?? [];
    const leading = Math.min(size + 2, (h - 80) / Math.max(1, lines.length));
    lines.forEach((line, i) => {
      ops += `BT /F1 ${size} Tf 40 ${(h - 40 - i * leading).toFixed(2)} Td (${esc(line)}) Tj ET\n`;
    });
    for (let i = 0; i < (p.gapLines ?? 0); i++) ops += `BT /F2 28 Tf 50 ${(h - 80 - i * 50).toFixed(2)} Td <0102030401020304> Tj ET\n`;
    for (let i = 0; i < (p.emptyGapLines ?? 0); i++) ops += `BT /F2 28 Tf 50 ${(h - 80 - i * 50).toFixed(2)} Td <0505050505> Tj ET\n`;
    for (let i = 0; i < (p.spaceGlyphLines ?? 0); i++) ops += `BT /F3 28 Tf 50 ${(h - 80 - i * 50).toFixed(2)} Td <0102030401020304> Tj ET\n`;
    if (p.image) ops += `q 300 0 0 200 100 300 cm /${p.image === 'tiny' ? 'Im2' : 'Im1'} Do Q\n`;
    const body = Buffer.from(ops, 'latin1');
    const content = add(Buffer.concat([Buffer.from(`<< /Length ${body.length} >>\nstream\n`, 'latin1'), body, Buffer.from('\nendstream', 'latin1')]));
    kids.push(add(`<< /Type /Page /Parent ${pagesObj} 0 R /MediaBox [0 0 ${w} ${h}] /Contents ${content} 0 R /Resources << /Font << /F1 ${font} 0 R${gapFont ? ` /F2 ${gapFont} 0 R /F3 ${spaceFont} 0 R` : ''} >> /XObject << /Im1 ${image} 0 R${tiny ? ` /Im2 ${tiny} 0 R` : ''} >> >> >>`));
  }
  objs[catalog - 1] = `<< /Type /Catalog /Pages ${pagesObj} 0 R >>`;
  objs[pagesObj - 1] = `<< /Type /Pages /Kids [${kids.map((k) => `${k} 0 R`).join(' ')}] /Count ${kids.length} >>`;

  const id = crypto.createHash('md5').update(JSON.stringify(pages)).digest();
  let trailerExtra = '';
  if (opts.userPassword !== undefined) {
    // Standard security handler, revision 2 (40-bit RC4). The content is left unencrypted: the
    // reader refuses before decrypting anything, which is all the tests need.
    const P = -44;
    const pBytes = Buffer.alloc(4);
    pBytes.writeInt32LE(P);
    const O = rc4(md5(padded('owner')).subarray(0, 5), padded(opts.userPassword));
    const key = md5(padded(opts.userPassword), O, pBytes, id).subarray(0, 5);
    const U = rc4(key, PAD);
    const enc = add(`<< /Filter /Standard /V 1 /R 2 /O <${O.toString('hex')}> /U <${U.toString('hex')}> /P ${P} >>`);
    trailerExtra = ` /Encrypt ${enc} 0 R`;
  }

  const parts: Buffer[] = [Buffer.from('%PDF-1.4\n', 'latin1')];
  let length = parts[0]!.length;
  const offsets: number[] = [];
  objs.forEach((o, i) => {
    offsets.push(length);
    const b = Buffer.concat([Buffer.from(`${i + 1} 0 obj\n`, 'latin1'), typeof o === 'string' ? Buffer.from(o, 'latin1') : o, Buffer.from('\nendobj\n', 'latin1')]);
    parts.push(b);
    length += b.length;
  });
  let xref = `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`;
  for (const off of offsets) xref += `${String(off).padStart(10, '0')} 00000 n \n`;
  xref += `trailer\n<< /Size ${objs.length + 1} /Root ${catalog} 0 R /ID [<${id.toString('hex')}> <${id.toString('hex')}>]${trailerExtra} >>\nstartxref\n${length}\n%%EOF\n`;
  parts.push(Buffer.from(xref, 'latin1'));
  return Buffer.concat(parts);
}

/** Invented prose, `n` characters or a little more. */
export function prose(seed: string, n: number): string[] {
  const words = ['matrix', 'vector', 'space', 'basis', 'linear', 'map', 'kernel', 'image', 'rank', 'proof', 'lemma', 'example'];
  const lines: string[] = [];
  let total = 0;
  let k = seed.length;
  while (total < n) {
    const line = Array.from({ length: 12 }, () => words[(k = (k * 31 + 7) % 9973) % words.length]).join(' ');
    lines.push(line);
    total += line.length + 1;
  }
  return lines;
}
