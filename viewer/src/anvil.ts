// Reads the block data out of Minecraft region files (Anvil, numeric block ids: Minecraft 1.2 to 1.12).
import { inflate } from './zip.ts';

export interface Section {
  y: number;
  /** 4096 block ids, index x + 16 * z + 256 * y. */
  blocks: Uint8Array;
  /** 2048 packed nibbles, the even index in the low half. */
  data: Uint8Array;
}

export interface Chunk {
  x: number;
  z: number;
  sections: Section[];
}

export class UnsupportedWorldError extends Error {}

export const UPGRADED_WORLD =
  'This world was opened in Minecraft 1.13 or newer, which rewrote it in a different format. Export the city again and open the fresh copy.';

class NbtReader {
  #bytes: Uint8Array;
  #view: DataView;
  #p = 0;
  #text = new TextDecoder();

  constructor(bytes: Uint8Array) {
    this.#bytes = bytes;
    this.#view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  }

  u8(): number {
    return this.#view.getUint8(this.#p++);
  }

  i32(): number {
    const v = this.#view.getInt32(this.#p);
    this.#p += 4;
    return v;
  }

  string(): string {
    const n = this.#view.getUint16(this.#p);
    const s = this.#text.decode(this.#bytes.subarray(this.#p + 2, this.#p + 2 + n));
    this.#p += 2 + n;
    return s;
  }

  byteArray(): Uint8Array {
    const n = this.i32();
    if (n < 0 || this.#p + n > this.#bytes.length) throw new Error('Damaged chunk data');
    const a = this.#bytes.subarray(this.#p, this.#p + n);
    this.#p += n;
    return a;
  }

  skip(type: number): void {
    switch (type) {
      case 1: this.#p += 1; break;
      case 2: this.#p += 2; break;
      case 3: case 5: this.#p += 4; break;
      case 4: case 6: this.#p += 8; break;
      case 7: this.byteArray(); break;
      case 8: this.string(); break;
      case 9: {
        const item = this.u8();
        const n = this.i32();
        if (item !== 0) for (let i = 0; i < n; i++) this.skip(item);
        break;
      }
      case 10: this.compound((_, t) => this.skip(t)); break;
      case 11: { const n = this.i32(); this.#p += 4 * n; break; }
      case 12: { const n = this.i32(); this.#p += 8 * n; break; }
      default: throw new Error(`Damaged chunk data (tag type ${type})`);
    }
  }

  /** Calls visit for every entry; visit must consume the value (or skip it). */
  compound(visit: (name: string, type: number) => void): void {
    for (let type = this.u8(); type !== 0; type = this.u8()) visit(this.string(), type);
  }
}

export function parseChunk(bytes: Uint8Array): Chunk {
  const r = new NbtReader(bytes);
  const chunk: Chunk = { x: 0, z: 0, sections: [] };
  let upgraded = false;

  const section = () => {
    let y = 0;
    let blocks: Uint8Array | null = null;
    let data: Uint8Array | null = null;
    r.compound((name, type) => {
      if (name === 'Y' && type === 1) y = r.u8();
      else if (name === 'Blocks' && type === 7) blocks = r.byteArray();
      else if (name === 'Data' && type === 7) data = r.byteArray();
      else {
        if (name === 'Palette' || name === 'block_states') upgraded = true;
        r.skip(type);
      }
    });
    if (blocks && data && y < 16) chunk.sections.push({ y, blocks, data });
  };

  if (r.u8() !== 10) throw new Error('Damaged chunk data');
  r.string();
  let level = false;
  r.compound((name, type) => {
    if (name !== 'Level' || type !== 10) {
      if (name === 'sections') upgraded = true; // Minecraft 1.18 dropped the "Level" wrapper
      return r.skip(type);
    }
    level = true;
    r.compound((key, t) => {
      if (key === 'xPos' && t === 3) chunk.x = r.i32();
      else if (key === 'zPos' && t === 3) chunk.z = r.i32();
      else if (key === 'Sections' && t === 9) {
        const item = r.u8();
        const n = r.i32();
        for (let i = 0; i < n; i++) item === 10 ? section() : r.skip(item);
      } else r.skip(t);
    });
  });
  if (upgraded) throw new UnsupportedWorldError(UPGRADED_WORLD);
  if (!level) throw new Error('Damaged chunk data');
  return chunk;
}

/**
 * Reads the chunks of a region for which wanted(localX, localZ) is true (0..31 each) and hands them over one by one.
 */
export async function readRegion(
  file: Blob,
  wanted: (x: number, z: number) => boolean,
  onChunk: (chunk: Chunk) => void,
): Promise<void> {
  if (file.size < 8192) return;
  const header = new DataView(await file.slice(0, 4096).arrayBuffer());
  const places: number[] = [];
  for (let i = 0; i < 1024; i++) {
    const location = header.getUint32(i * 4);
    if (location !== 0 && wanted(i & 31, i >> 5)) places.push(location);
  }
  // Many small reads take longer than one of the whole file, which is about 4 MB.
  const all = places.length > 64 ? await file.arrayBuffer() : null;
  const jobs: Promise<void>[] = [];
  const readOne = async (start: number, sectors: number) => {
    const bytes = all
      ? new Uint8Array(all, Math.min(start, all.byteLength), Math.max(0, Math.min(sectors * 4096, all.byteLength - start)))
      : new Uint8Array(await file.slice(start, start + sectors * 4096).arrayBuffer());
    if (bytes.byteLength < 5) throw new Error('A region file is cut off');
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const length = view.getUint32(0) - 1;
    const compression = view.getUint8(4);
    if (compression !== 1 && compression !== 2) throw new Error(`Unsupported chunk compression ${compression}`);
    if (length < 0 || 5 + length > bytes.byteLength) throw new Error('A region file is cut off');
    const packed = new Blob([bytes.subarray(5, 5 + length)]);
    onChunk(parseChunk(await inflate(packed, compression === 1 ? 'gzip' : 'deflate')));
  };
  for (const location of places) {
    jobs.push(readOne((location >>> 8) * 4096, location & 255));
    if (jobs.length >= 32) await Promise.all(jobs.splice(0));
  }
  await Promise.all(jobs);
}
