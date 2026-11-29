/**
 * PNG → RGBA, 8 bits per channel, for slide pictures in the extraction worker. Self-contained (only
 * `fflate`), like office.ts, so it also runs from source in tests. Every colour type and bit depth,
 * interlaced or not. The inflated size is fixed by the header and fflate inflates into a buffer of
 * that size, so a stream that lies about its size is cut there, never grown.
 */
import { unzlibSync } from 'fflate';

export interface Rgba {
  data: Uint8Array;
  width: number;
  height: number;
}

interface Header {
  width: number;
  height: number;
  depth: number;
  type: number;
  channels: number;
  palette: Uint8Array | null;
  trns: Uint8Array | null;
}

const SIGNATURE = [137, 80, 78, 71, 13, 10, 26, 10];
const CHANNELS: Record<number, number> = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };
const DEPTHS: Record<number, number[]> = { 0: [1, 2, 4, 8, 16], 2: [8, 16], 3: [1, 2, 4, 8], 4: [8, 16], 6: [8, 16] };
/** Adam7: x0, y0, dx, dy of each pass. */
const ADAM7: ReadonlyArray<readonly [number, number, number, number]> = [
  [0, 0, 8, 8],
  [4, 0, 8, 8],
  [0, 4, 4, 8],
  [2, 0, 4, 4],
  [0, 2, 2, 4],
  [1, 0, 2, 2],
  [0, 1, 1, 2],
];
const PLAIN: ReadonlyArray<readonly [number, number, number, number]> = [[0, 0, 1, 1]];

export function isPng(bytes: Uint8Array): boolean {
  return bytes.length >= 8 && SIGNATURE.every((b, i) => bytes[i] === b);
}

/** The decoded image, or null when it is not a PNG this reader can decode or is over maxPixels. */
export function decodePng(bytes: Uint8Array, maxPixels: number): Rgba | null {
  if (!isPng(bytes)) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let width = 0;
  let height = 0;
  let depth = 0;
  let type = -1;
  let interlaced = false;
  let palette: Uint8Array | null = null;
  let trns: Uint8Array | null = null;
  const idat: Uint8Array[] = [];
  let idatSize = 0;
  for (let at = 8; at + 12 <= bytes.length; ) {
    const len = view.getUint32(at);
    const name = String.fromCharCode(bytes[at + 4]!, bytes[at + 5]!, bytes[at + 6]!, bytes[at + 7]!);
    const data = bytes.subarray(at + 8, at + 8 + len);
    if (data.length !== len) return null;
    if (name === 'IHDR') {
      if (len < 13) return null;
      width = view.getUint32(at + 8);
      height = view.getUint32(at + 12);
      depth = data[8]!;
      type = data[9]!;
      if (data[10] !== 0 || data[11] !== 0 || data[12]! > 1) return null;
      interlaced = data[12] === 1;
    } else if (name === 'PLTE') palette = data;
    else if (name === 'tRNS') trns = data;
    else if (name === 'IDAT') {
      idat.push(data);
      idatSize += len;
    } else if (name === 'IEND') break;
    at += 12 + len;
  }
  const channels = CHANNELS[type];
  if (!channels || !DEPTHS[type]!.includes(depth) || width < 1 || height < 1 || width * height > maxPixels || !idat.length) return null;
  if (type === 3 && !palette) return null;

  const h: Header = { width, height, depth, type, channels, palette, trns };
  const bits = channels * depth;
  const passes = (interlaced ? ADAM7 : PLAIN).map(([x0, y0, dx, dy]) => {
    const w = Math.max(0, Math.ceil((width - x0) / dx));
    const rows = Math.max(0, Math.ceil((height - y0) / dy));
    return { x0, y0, dx, dy, w, rows, row: Math.ceil((w * bits) / 8) };
  });
  const total = passes.reduce((n, p) => n + (p.w && p.rows ? p.rows * (1 + p.row) : 0), 0);
  // ArrayBuffers are outside the worker's heap limit: the inflated data may be no bigger than the
  // RGBA output (so a 16-bit image is held to half the pixels).
  if (total > 4 * maxPixels + height) return null;

  const zipped = new Uint8Array(idatSize);
  let o = 0;
  for (const d of idat) {
    zipped.set(d, o);
    o += d.length;
  }
  let raw: Uint8Array;
  try {
    raw = unzlibSync(zipped, { out: new Uint8Array(total) });
  } catch {
    return null;
  }
  if (raw.length < total) return null;

  const out = new Uint8Array(width * height * 4);
  const pixel = pixelReader(h);
  const step = Math.max(1, bits >> 3); // bytes per pixel, for the filters
  let at = 0;
  for (const p of passes) {
    if (!p.w || !p.rows) continue;
    let prev = new Uint8Array(p.row);
    let cur = new Uint8Array(p.row);
    for (let y = 0; y < p.rows; y++) {
      if (!unfilter(raw[at]!, raw.subarray(at + 1, at + 1 + p.row), prev, cur, step)) return null;
      at += 1 + p.row;
      for (let x = 0; x < p.w; x++) pixel(cur, x, out, ((p.y0 + y * p.dy) * width + (p.x0 + x * p.dx)) * 4);
      [prev, cur] = [cur, prev];
    }
  }
  return { data: out, width, height };
}

/** For one image: pixel x of an unfiltered scanline → RGBA at out[q]. */
function pixelReader(h: Header): (line: Uint8Array, x: number, out: Uint8Array, q: number) => void {
  const { depth, type, palette, trns } = h;
  const max = (1 << depth) - 1;
  let line: Uint8Array = new Uint8Array(0);
  const sample = (i: number): number => {
    if (depth === 8) return line[i]!;
    if (depth === 16) return (line[2 * i]! << 8) | line[2 * i + 1]!;
    const bit = i * depth;
    return (line[bit >> 3]! >> (8 - depth - (bit & 7))) & max;
  };
  const scale = (v: number) => (depth === 16 ? v >> 8 : depth === 8 ? v : Math.round((v * 255) / max));
  // tRNS for grey and RGB holds the one sample value (at the image's depth) that is transparent.
  const k = [0, 1, 2].map((i) => (trns && trns.length >= 2 * i + 2 ? (trns[2 * i]! << 8) | trns[2 * i + 1]! : -1));
  return (scanline, x, out, q) => {
    line = scanline;
    const s = x * h.channels;
    if (type === 3) {
      const i = sample(s);
      out[q] = palette![i * 3] ?? 0;
      out[q + 1] = palette![i * 3 + 1] ?? 0;
      out[q + 2] = palette![i * 3 + 2] ?? 0;
      out[q + 3] = trns?.[i] ?? 255;
    } else if (type === 0 || type === 4) {
      const v = sample(s);
      out[q] = out[q + 1] = out[q + 2] = scale(v);
      out[q + 3] = type === 4 ? scale(sample(s + 1)) : v === k[0] ? 0 : 255;
    } else {
      const r = sample(s);
      const g = sample(s + 1);
      const b = sample(s + 2);
      out[q] = scale(r);
      out[q + 1] = scale(g);
      out[q + 2] = scale(b);
      out[q + 3] = type === 6 ? scale(sample(s + 3)) : r === k[0] && g === k[1] && b === k[2] ? 0 : 255;
    }
  };
}

/** Reverses one scanline's filter into `cur`; false for an unknown filter type. */
function unfilter(filter: number, line: Uint8Array, prev: Uint8Array, cur: Uint8Array, step: number): boolean {
  const n = line.length;
  switch (filter) {
    case 0:
      cur.set(line);
      return true;
    case 1:
      for (let i = 0; i < n; i++) cur[i] = line[i]! + (i >= step ? cur[i - step]! : 0);
      return true;
    case 2:
      for (let i = 0; i < n; i++) cur[i] = line[i]! + prev[i]!;
      return true;
    case 3:
      for (let i = 0; i < n; i++) cur[i] = line[i]! + (((i >= step ? cur[i - step]! : 0) + prev[i]!) >> 1);
      return true;
    case 4:
      for (let i = 0; i < n; i++) {
        const a = i >= step ? cur[i - step]! : 0;
        const b = prev[i]!;
        const c = i >= step ? prev[i - step]! : 0;
        const p = a + b - c;
        const pa = Math.abs(p - a);
        const pb = Math.abs(p - b);
        const pc = Math.abs(p - c);
        cur[i] = line[i]! + (pa <= pb && pa <= pc ? a : pb <= pc ? b : c);
      }
      return true;
    default:
      return false;
  }
}
