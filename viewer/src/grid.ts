// The blocks of one region (512 x 512) plus a rim of 4 blocks from its neighbours, so that faces at the
// region's edge are decided with the real neighbouring blocks.
import type { Chunk } from './anvil.ts';
import { Kind, OUTSIDE, ROOM, VOID, blocksAir, farSolid, kind } from './blocks.ts';

export interface Grid {
  /** Width and depth, including the rim. */
  size: number;
  rim: number;
  height: number;
  /** State per cell, index x + z * size + y * size * size. */
  cells: Uint16Array;
  /**
   * What is in each bin of rim x rim x rim cells (4 blocks at full detail, 2 and 1 when simplified), so that most
   * of the air and the underground can be skipped. Index x + z * bins + y * bins * bins, bins = size / rim.
   */
  bins: Uint8Array;
}

export const Bin = { Air: 0, Mixed: 1, Void: 2, Solid: 3 } as const;

/**
 * The two big arrays, kept for the next region: a worker would otherwise leave hundreds of MB to the garbage
 * collector with every region. So only one full-detail grid can be in use at a time.
 */
let cellBuffer = new Uint16Array(0);
let seenBuffer = new Uint8Array(0);

export const RIM = 4; // bins rely on it being 4: see closeUnderground
export const REGION = 512;

/** An empty region, everything outside of the city marked as such. inside(x, z) says whether a rim side exists. */
export function createGrid(height: number, hasRegion: (dx: number, dz: number) => boolean): Grid {
  const size = REGION + 2 * RIM;
  const length = size * size * height;
  if (cellBuffer.length < length) cellBuffer = new Uint16Array(length);
  const cells = cellBuffer.subarray(0, length).fill(0);
  const rows = (dx: number, dz: number) => {
    const x0 = dx < 0 ? 0 : dx > 0 ? size - RIM : RIM;
    const z0 = dz < 0 ? 0 : dz > 0 ? size - RIM : RIM;
    const w = dx === 0 ? REGION : RIM;
    const d = dz === 0 ? REGION : RIM;
    for (let y = 0; y < height; y++) {
      for (let z = z0; z < z0 + d; z++) {
        const start = x0 + z * size + y * size * size;
        cells.fill(OUTSIDE, start, start + w);
      }
    }
  };
  for (let dx = -1; dx <= 1; dx++) for (let dz = -1; dz <= 1; dz++) if ((dx || dz) && !hasRegion(dx, dz)) rows(dx, dz);
  return { size, rim: RIM, height, cells, bins: new Uint8Array((size / RIM) ** 2 * (height / RIM)).fill(Bin.Mixed) };
}

/** Copies the part of a chunk that lies within the grid. baseX and baseZ are the region's first block. */
export function putChunk(grid: Grid, chunk: Chunk, baseX: number, baseZ: number): void {
  const { size, rim, cells } = grid;
  const gx = chunk.x * 16 - baseX + rim;
  const gz = chunk.z * 16 - baseZ + rim;
  const x0 = Math.max(0, -gx);
  const x1 = Math.min(16, size - gx);
  const z0 = Math.max(0, -gz);
  const z1 = Math.min(16, size - gz);
  for (const { y: sectionY, blocks, data } of chunk.sections) {
    for (let y = 0; y < 16 && sectionY * 16 + y < grid.height; y++) {
      for (let z = z0; z < z1; z++) {
        let from = x0 + z * 16 + y * 256;
        let to = gx + x0 + (gz + z) * size + (sectionY * 16 + y) * size * size;
        for (let x = x0; x < x1; x++, from++, to++) {
          const id = blocks[from]!;
          if (id !== 0) cells[to] = (id << 4) | ((data[from >> 1]! >> ((from & 1) * 4)) & 15);
        }
      }
    }
  }
}

const UNKNOWN = 0;
const OPEN = 1;
const HOLLOW = 2;
const WALL = 3;

/**
 * Finds the space that cannot be seen from outside: the hollow under the terrain becomes VOID in the grid itself.
 * Returns the class of each cell, from which simplify() also closes the rooms inside of buildings.
 */
export function closeUnderground(grid: Grid): Uint8Array {
  const { size, height, cells } = grid;
  const layer = size * size;
  if (seenBuffer.length < cells.length) seenBuffer = new Uint8Array(cells.length);
  const seen = seenBuffer.subarray(0, cells.length).fill(UNKNOWN);
  for (let i = 0; i < cells.length; i++) {
    const s = cells[i]!;
    if (s !== 0 && (blocksAir[s] || s === OUTSIDE)) seen[i] = WALL;
  }

  let stack = new Int32Array(1 << 20);
  let top = 0;
  const push = (i: number) => {
    if (top === stack.length) {
      const bigger = new Int32Array(stack.length * 2);
      bigger.set(stack);
      stack = bigger;
    }
    stack[top++] = i;
  };
  const spread = (mark: number) => {
    while (top > 0) {
      const i = stack[--top]!;
      if (i > 0 && seen[i - 1] === UNKNOWN && i % size > 0) { seen[i - 1] = mark; push(i - 1); }
      if (seen[i + 1] === UNKNOWN && i % size < size - 1) { seen[i + 1] = mark; push(i + 1); }
      if (i >= size && seen[i - size] === UNKNOWN && i % layer >= size) { seen[i - size] = mark; push(i - size); }
      if (i + size < cells.length && seen[i + size] === UNKNOWN && i % layer < layer - size) { seen[i + size] = mark; push(i + size); }
      if (i >= layer && seen[i - layer] === UNKNOWN) { seen[i - layer] = mark; push(i - layer); }
      if (i + layer < cells.length && seen[i + layer] === UNKNOWN) { seen[i + layer] = mark; push(i + layer); }
    }
  };
  /** Marks straight down (or up) from the top (bottom) layer; returns how far each column got. */
  const pour = (mark: number, start: number, step: number): Int16Array => {
    const depth = new Int16Array(layer);
    for (let n = 0, y = start, going = true; going && n < height; n++, y += step) {
      const at = y * layer;
      going = false;
      for (let c = 0; c < layer; c++) if (depth[c] === n && seen[at + c] === UNKNOWN) { seen[at + c] = mark; depth[c] = n + 1; going = true; }
    }
    return depth;
  };
  // From below first. A column without any ground belongs to the open air instead.
  const hollow = pour(HOLLOW, 0, 1);
  for (let c = 0; c < layer; c++) if (hollow[c] === height) for (let y = 0; y < height; y++) seen[y * layer + c] = OPEN;
  pour(OPEN, height - 1, -1);

  // What is left are rooms, and the space under roofs and overhangs, which belongs to whatever it is connected to.
  const left: number[] = [];
  for (let i = seen.indexOf(UNKNOWN); i !== -1; i = seen.indexOf(UNKNOWN, i + 1)) left.push(i);
  for (const mark of [OPEN, HOLLOW]) {
    for (const i of left) {
      if (seen[i] !== UNKNOWN) continue;
      const x = i % size;
      const c = i % layer;
      if ((x > 0 && seen[i - 1] === mark) || (x < size - 1 && seen[i + 1] === mark)
        || (c >= size && seen[i - size] === mark) || (c < layer - size && seen[i + size] === mark)) {
        seen[i] = mark;
        push(i);
      }
    }
    spread(mark);
  }
  // A room that reaches over the region's edge stays open, so that both regions agree on it.
  for (let y = 0; y < height; y++) {
    for (let a = 0; a < size; a++) {
      for (const c of [a, a + (size - 1) * size, a * size, a * size + size - 1]) {
        const i = y * layer + c;
        if (seen[i] === UNKNOWN) { seen[i] = OPEN; push(i); }
      }
    }
  }
  spread(OPEN);

  // Only plain air: a lamp hanging in the hollow would otherwise turn into rock, which is harmless but wrong.
  const across = size / RIM;
  const full = RIM ** 3;
  const air = new Uint8Array(across * across);
  const hollows = new Uint8Array(across * across);
  const solids = new Uint8Array(across * across);
  for (let y = 0, i = 0; y < height; y++) {
    for (let z = 0; z < size; z++) {
      const row = Math.floor(z / RIM) * across;
      for (let x = 0; x < size; x++, i++) {
        const state = cells[i]!;
        if (state !== 0) {
          if (kind[state] === Kind.Solid) solids[row + (x >> 2)]!++;
          continue;
        }
        const s = seen[i];
        if (s === OPEN) air[row + (x >> 2)]!++;
        else if (s === HOLLOW) { cells[i] = VOID; hollows[row + (x >> 2)]!++; }
      }
    }
    if (y % RIM !== RIM - 1) continue;
    const at = Math.floor(y / RIM) * across * across;
    for (let k = 0; k < air.length; k++) grid.bins[at + k] = air[k] === full ? Bin.Air : hollows[k] === full ? Bin.Void : solids[k] === full ? Bin.Solid : Bin.Mixed;
    air.fill(0);
    hollows.fill(0);
    solids.fill(0);
  }
  return seen;
}

/** The grid at half resolution. seen (from closeUnderground) is only passed for the first step. */
export function simplify(grid: Grid, seen: Uint8Array | null): Grid {
  const size = grid.size / 2;
  const height = grid.height / 2;
  const cells = new Uint16Array(size * size * height);
  const from = grid.cells;
  const layer = grid.size * grid.size;
  const offsets = [
    layer, layer + 1, layer + grid.size, layer + grid.size + 1, // upper four first: they are what you see from above
    0, 1, grid.size, grid.size + 1,
  ];
  const states = [0, 0, 0, 0, 0, 0, 0, 0];
  const half = grid.rim / 2;
  const across = size / half;
  for (let bin = 0; bin < grid.bins.length; bin++) {
    const content = grid.bins[bin]!;
    if (content === Bin.Air) continue;
    const bx = (bin % across) * half;
    const bz = (Math.floor(bin / across) % across) * half;
    const by = Math.floor(bin / (across * across)) * half;
    for (let y = by; y < by + half; y++) for (let z = bz; z < bz + half; z++) {
      for (let x = bx, to = bx + z * size + y * size * size; x < bx + half; x++, to++) {
        if (content === Bin.Void) { cells[to] = VOID; continue; }
        const at = 2 * x + 2 * z * grid.size + 2 * y * layer;
        let filled = 0;
        let outside = 0;
        for (let k = 0; k < 8; k++) {
          const i = at + offsets[k]!;
          let s = from[i]!;
          if (s === OUTSIDE) outside++;
          else if (seen !== null && seen[i] === UNKNOWN && !farSolid[s]) s = ROOM;
          else if (!farSolid[s]) s = 0;
          states[k] = s;
          if (s !== 0 && s !== OUTSIDE) filled++;
        }
        if (outside > 0) { cells[to] = OUTSIDE; continue; }
        if (filled < 2) continue;
        cells[to] = pick(states);
      }
    }
  }
  return { size, rim: half, height, cells, bins: grid.bins };
}

/** The most common real block among the upper four cells, else among the lower four, else the filling. */
function pick(states: number[]): number {
  for (let half = 0; half < 8; half += 4) {
    let best = 0;
    let bestCount = 0;
    for (let a = half; a < half + 4; a++) {
      const s = states[a]!;
      if (s === 0 || s === VOID || s === ROOM) continue;
      let count = 0;
      for (let b = half; b < half + 4; b++) if (states[b] === s) count++;
      if (count > bestCount) { best = s; bestCount = count; }
    }
    if (best !== 0) return best;
  }
  return states.includes(VOID) ? VOID : ROOM;
}

/** True for the kinds that hide whatever is behind them. */
export const isOpaque = (state: number): boolean => kind[state] === Kind.Solid;
