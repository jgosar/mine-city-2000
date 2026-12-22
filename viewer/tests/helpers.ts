import { deflateSync } from 'node:zlib';
import { createGrid } from '../src/grid.ts';
import type { Grid } from '../src/grid.ts';

const named = (type: number, name: string, body: Buffer) => {
  const head = Buffer.alloc(3);
  head.writeUInt8(type);
  head.writeUInt16BE(name.length, 1);
  return Buffer.concat([head, Buffer.from(name), body]);
};
const int = (v: number) => { const b = Buffer.alloc(4); b.writeInt32BE(v); return b; };
const end = Buffer.from([0]);

/** The NBT of a chunk with the given sections, plus tags of other types that a reader has to skip. */
export function chunkNbt(x: number, z: number, sections: { y: number; blocks: Uint8Array; data: Uint8Array }[], extra = Buffer.alloc(0)): Buffer {
  const list = sections.map((s) => Buffer.concat([
    named(7, 'Blocks', Buffer.concat([int(4096), s.blocks])), named(7, 'Data', Buffer.concat([int(2048), s.data])),
    named(1, 'Y', Buffer.from([s.y])), extra, end,
  ]));
  const level = Buffer.concat([
    named(11, 'HeightMap', Buffer.concat([int(2), int(7), int(8)])),
    named(4, 'LastUpdate', Buffer.alloc(8)),
    named(9, 'Entities', Buffer.concat([Buffer.from([1]), int(0)])),
    named(9, 'TileEntities', Buffer.concat([Buffer.from([10]), int(1), named(8, 'id', Buffer.concat([Buffer.from([0, 3]), Buffer.from('Bed')])), end])),
    named(3, 'xPos', int(x)), named(3, 'zPos', int(z)),
    named(9, 'Sections', Buffer.concat([Buffer.from([10]), int(list.length), ...list])), end,
  ]);
  return Buffer.concat([named(10, '', Buffer.concat([named(10, 'Level', level), end]))]);
}

/** A region file with the given chunks. */
export function regionFile(chunks: { x: number; z: number; nbt: Buffer }[]): Blob {
  const header = Buffer.alloc(8192);
  const bodies: Buffer[] = [];
  let sector = 2;
  for (const { x, z, nbt } of chunks) {
    const packed = deflateSync(nbt);
    const body = Buffer.concat([int(packed.length + 1), Buffer.from([2]), packed]);
    const sectors = Math.ceil(body.length / 4096);
    header.writeUInt32BE((sector << 8) | sectors, 4 * ((x & 31) + (z & 31) * 32));
    bodies.push(body, Buffer.alloc(sectors * 4096 - body.length));
    sector += sectors;
  }
  return new Blob([Buffer.concat([header, ...bodies])]);
}

export const cellAt = (grid: Grid, x: number, y: number, z: number) => x + grid.rim + (z + grid.rim) * grid.size + y * grid.size * grid.size;

/** A small world: ground at y 4 with a hollow below, hills, a hollow house with a window, water and a few models. */
export function testGrid(): Grid {
  const grid = createGrid(48, () => false);
  const put = (x: number, y: number, z: number, id: number, data = 0) => { grid.cells[cellAt(grid, x, y, z)] = id * 16 + data; };
  for (let x = 0; x < 512; x++) for (let z = 0; z < 512; z++) {
    const h = 4 + (((x >> 4) * 7 + (z >> 4) * 3) % 5);
    put(x, h - 1, z, 24);
    put(x, h, z, 24, (x * z) % 7 === 0 ? 2 : 0);
    for (let y = 4; y < h - 1; y++) put(x, y, z, 24); // closes the steps between two heights
  }
  for (let x = 20; x < 30; x++) for (let z = 20; z < 30; z++) for (let y = 16; y < 24; y++) {
    if (x === 20 || x === 29 || z === 20 || z === 29 || y === 16 || y === 23) put(x, y, z, 35, 14);
  }
  for (let x = 200; x < 260; x++) for (let z = 200; z < 260; z++) for (let y = 0; y < 30; y++) put(x, y, z, 1);
  put(230, 15, 230, 0); // a cave in the middle of the rock
  put(20, 19, 25, 20);
  put(24, 17, 24, 54, 3);
  for (let x = 60; x < 70; x++) for (let z = 60; z < 70; z++) { put(x, 14, z, 1); put(x, 15, z, 9); put(x, 17, z, 18); put(x, 18, z, 18); }
  return grid;
}
