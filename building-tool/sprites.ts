// Reads the building pictures out of the user's own SimCity 2000 for Windows. They are never copied into this project.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { picture } from './png.ts';
import type { Picture } from './png.ts';

/** The large picture of the building with ID n is sprite 1000 + n. */
const FIRST_BUILDING = 1000;

const Row = { Pixels: 1, End: 2 } as const;
const Run = { Skip: 3, Pixels: 4, End: 2 } as const;

/** Unpacks one sprite: every row is a length and a list of runs, each either skipped (transparent) or followed by its pixels. */
export function decodeSprite(file: Buffer, offset: number, width: number, height: number, palette: Uint8Array): Picture {
  const result = picture(width, height);
  let p = offset;
  for (let y = 0; y < height; y++) {
    const length = file.readUInt8(p);
    const kind = file.readUInt8(p + 1);
    p += 2;
    if (kind === Row.End) break;
    if (kind !== Row.Pixels) throw new Error(`Unknown sprite row type ${kind}`);
    const end = p + length;
    for (let x = 0; p < end;) {
      const count = file.readUInt8(p);
      const run = file.readUInt8(p + 1);
      p += 2;
      if (run === Run.End) break;
      if (run === Run.Skip) x += count;
      else if (run === Run.Pixels) {
        if (x + count > width) throw new Error('Damaged sprite');
        for (let i = 0; i < count; i++, x++) {
          const colour = file.readUInt8(p + i) * 3;
          result.data.set([palette[colour]!, palette[colour + 1]!, palette[colour + 2]!, 255], (y * width + x) * 4);
        }
        p += count + (count & 1); // runs are padded to an even length
      } else if (run !== 0) throw new Error(`Unknown sprite run type ${run}`);
    }
    p = end;
  }
  return result;
}

/** The colours of a BMP file with 256 colours, as RGB. */
export function readPalette(bmp: Buffer): Uint8Array {
  if (bmp.toString('latin1', 0, 2) !== 'BM' || bmp.readUInt16LE(28) !== 8) throw new Error('The SimCity 2000 palette file has an unexpected format');
  const start = 14 + bmp.readUInt32LE(14);
  const palette = new Uint8Array(768);
  for (let i = 0; i < 256; i++) palette.set([bmp[start + 4 * i + 2]!, bmp[start + 4 * i + 1]!, bmp[start + 4 * i]!], 3 * i);
  return palette;
}

export function mirror(p: Picture): Picture {
  const result = picture(p.width, p.height);
  for (let y = 0; y < p.height; y++) {
    for (let x = 0; x < p.width; x++) {
      const from = (y * p.width + x) * 4;
      result.data.set(p.data.subarray(from, from + 4), (y * p.width + p.width - 1 - x) * 4);
    }
  }
  return result;
}

/** The first building; the IDs below are rubble, trees, roads, rails, wires and bridges, whose gaps are all real. */
const FIRST_SOLID = 112;
/** The blades of the wind turbine are drawn see-through on purpose. */
const WIND_TURBINE = 200;
/** The largest group of missing white pixels in any building. Larger holes are real, such as the space between two chimneys. */
const LARGEST_DETAIL = 15;

/**
 * Puts back the white parts of a building. White was the colour for "transparent" when the game's graphics were made: it is in
 * the palette, but no building has a single white pixel. White details, such as the H on the hospital's roof, became holes that
 * the ground shows through. Holes that are large or connected to the outside, also diagonally, stay open (gaps, smoke).
 */
export function restoreWhite(sprite: Picture): Picture {
  const { width, height } = sprite;
  const result = { width, height, data: sprite.data.slice() };
  const isOpen = (x: number, y: number) => x < 0 || y < 0 || x >= width || y >= height || sprite.data[(y * width + x) * 4 + 3] === 0;
  const seen = new Uint8Array(width * height);

  /** All transparent pixels that are connected to this one along their sides, and whether they reach the edge. */
  const collect = (start: number) => {
    const pixels = [start];
    let outside = false;
    seen[start] = 1;
    for (const i of pixels) { // grows while it is being walked through
      const [x, y] = [i % width, Math.floor(i / width)];
      for (const [nx, ny] of [[x + 1, y], [x - 1, y], [x, y + 1], [x, y - 1]] as const) {
        if (nx < 0 || ny < 0 || nx >= width || ny >= height) outside = true;
        else if (isOpen(nx, ny) && !seen[ny * width + nx]) {
          seen[ny * width + nx] = 1;
          pixels.push(ny * width + nx);
        }
      }
    }
    return { pixels, outside };
  };

  const holes: number[][] = [];
  const around = new Uint8Array(width * height);
  for (let i = 0; i < seen.length; i++) {
    if (seen[i] || !isOpen(i % width, Math.floor(i / width))) continue;
    const { pixels, outside } = collect(i);
    if (outside) for (const p of pixels) around[p] = 1;
    else holes.push(pixels);
  }
  for (const hole of holes) {
    const leaks = hole.some((i) => [i - width - 1, i - width + 1, i + width - 1, i + width + 1].some((n) => around[n])); // never at the edge
    if (hole.length <= LARGEST_DETAIL && !leaks) for (const i of hole) result.data.set([255, 255, 255, 255], i * 4);
  }
  return result;
}

export class Sprites {
  #file: Buffer;
  #palette: Uint8Array;
  #index = new Map<number, { offset: number; width: number; height: number }>();

  constructor(simcity: string) {
    this.#file = fs.readFileSync(path.join(simcity, 'Data', 'LARGE.DAT'));
    this.#palette = readPalette(fs.readFileSync(path.join(simcity, 'Bitmaps', 'PAL_MSTR.BMP')));
    const count = this.#file.readUInt16BE(0);
    for (let i = 0; i < count; i++) {
      const p = 2 + 10 * i;
      this.#index.set(this.#file.readUInt16BE(p), {
        offset: this.#file.readUInt32BE(p + 2), height: this.#file.readUInt16BE(p + 6), width: this.#file.readUInt16BE(p + 8),
      });
    }
  }

  building(id: number, mirrored: boolean): Picture | null {
    const entry = this.#index.get(FIRST_BUILDING + id);
    if (!entry) return null;
    let sprite = decodeSprite(this.#file, entry.offset, entry.width, entry.height, this.#palette);
    if (id >= FIRST_SOLID && id !== WIND_TURBINE) sprite = restoreWhite(sprite);
    return mirrored ? mirror(sprite) : sprite;
  }
}

/** The folder of SimCity 2000: SIMCITY2000_DIR, what the installer wrote into the registry, or the usual places. */
export function findSimCity(): string | null {
  const candidates: string[] = [];
  if (process.env['SIMCITY2000_DIR']) candidates.push(process.env['SIMCITY2000_DIR']);
  else if (process.platform === 'win32') {
    try {
      const answer = execFileSync('reg', ['query', 'HKCU\\Software\\Maxis\\SimCity 2000\\Paths', '/v', 'Home'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
      const home = /REG_SZ\s+(.+?)\s*$/m.exec(answer);
      if (home) candidates.push(home[1]!);
    } catch {
      // Not installed for this user.
    }
    for (const root of ['C:\\Program Files (x86)', 'C:\\Program Files']) candidates.push(path.join(root, 'Maxis', 'SimCity 2000'));
  }
  return candidates.find((dir) => fs.existsSync(path.join(dir, 'Data', 'LARGE.DAT'))) ?? null;
}
