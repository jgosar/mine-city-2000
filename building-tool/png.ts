// Writes PNG files, and reads back the ones written here (it does not support other kinds of PNG files).
import { crc32, deflateSync, inflateSync } from 'node:zlib';

/** RGBA, 4 bytes per pixel. */
export interface Picture {
  width: number;
  height: number;
  data: Uint8Array;
}

export type Rgb = readonly [number, number, number];

const SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/** An empty picture: transparent, or filled with a colour. */
export function picture(width: number, height: number, fill?: Rgb): Picture {
  const p = { width, height, data: new Uint8Array(width * height * 4) };
  if (fill) rectangle(p, 0, 0, width, height, fill);
  return p;
}

export function rectangle(p: Picture, left: number, top: number, width: number, height: number, colour: Rgb): void {
  for (let y = Math.max(0, top); y < Math.min(p.height, top + height); y++) {
    for (let x = Math.max(0, left); x < Math.min(p.width, left + width); x++) p.data.set([...colour, 255], (y * p.width + x) * 4);
  }
}

/** Copies the pixels that are not transparent. */
export function draw(target: Picture, source: Picture, left: number, top: number): void {
  for (let y = 0; y < source.height; y++) {
    for (let x = 0; x < source.width; x++) {
      const from = (y * source.width + x) * 4;
      const tx = left + x;
      const ty = top + y;
      if (source.data[from + 3] === 0 || tx < 0 || ty < 0 || tx >= target.width || ty >= target.height) continue;
      target.data.set(source.data.subarray(from, from + 4), (ty * target.width + tx) * 4);
    }
  }
}

function chunk(type: string, body: Uint8Array): Buffer {
  const out = Buffer.alloc(12 + body.length);
  out.writeUInt32BE(body.length, 0);
  out.write(type, 4, 'latin1');
  out.set(body, 8);
  out.writeUInt32BE(crc32(out.subarray(4, 8 + body.length)), 8 + body.length);
  return out;
}

export function encodePng({ width, height, data }: Picture): Buffer {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, 6], 8); // 8 bits per channel, RGBA
  const rows = Buffer.alloc((width * 4 + 1) * height); // every row starts with its filter type, 0
  for (let y = 0; y < height; y++) rows.set(data.subarray(y * width * 4, (y + 1) * width * 4), y * (width * 4 + 1) + 1);
  return Buffer.concat([SIGNATURE, chunk('IHDR', header), chunk('IDAT', deflateSync(rows, { level: 9 })), chunk('IEND', new Uint8Array(0))]);
}

export function decodePng(file: Uint8Array): Picture {
  const b = Buffer.from(file.buffer, file.byteOffset, file.byteLength);
  if (!b.subarray(0, 8).equals(SIGNATURE)) throw new Error('This is not a PNG file.');
  const width = b.readUInt32BE(16);
  const height = b.readUInt32BE(20);
  const parts: Buffer[] = [];
  for (let p = 8; p < b.length; p += 12 + b.readUInt32BE(p)) {
    if (b.toString('latin1', p + 4, p + 8) === 'IDAT') parts.push(b.subarray(p + 8, p + 8 + b.readUInt32BE(p)));
  }
  const rows = inflateSync(Buffer.concat(parts));
  const stride = width * 4 + 1;
  const result = picture(width, height);
  const known = b[24] === 8 && b[25] === 6 && b[28] === 0 && rows.length === stride * height;
  for (let y = 0; y < height; y++) {
    if (!known || rows[y * stride] !== 0) throw new Error('This PNG file was not written by the building tool.');
    result.data.set(rows.subarray(y * stride + 1, (y + 1) * stride), y * width * 4);
  }
  return result;
}
