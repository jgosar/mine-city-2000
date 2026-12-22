// Where one can stand and what one bumps into. The meshes know nothing about that, and the blocks of the whole city
// would take too much memory, so the chunks around the walker are read from the region files again.
import { readRegion } from './anvil.ts';
import type { Chunk } from './anvil.ts';
import { Kind, kind, models } from './blocks.ts';
import { against, fenceArms, paneBoxes, slabBox, stairBoxes } from './shapes.ts';

/** x0, y0, z0, x1, y1, z1 in blocks. */
export type Box = readonly [number, number, number, number, number, number];

/** The state of the block at a place, see blocks.ts. */
export type StateAt = (x: number, y: number, z: number) => number;

const FULL: readonly number[][] = [[0, 0, 0, 16, 16, 16]];
const NOTHING: readonly number[][] = [];
const PRESSURE_PLATES = [70, 72];
const SNOW = 78;

/** The solid parts of a block in sixteenths. at(side) gives the state of its neighbour. */
export function solidParts(state: number, at: (side: number) => number): readonly (readonly number[])[] {
  const id = state >> 4;
  if (kind[state] === Kind.Air || (id >= 8 && id <= 11)) return NOTHING;
  const model = models[state];
  if (!model) return FULL;
  const data = state & 15;
  switch (model.shape) {
    case 'slab': return [slabBox(data)];
    case 'stairs': return stairBoxes(data);
    case 'pane': return paneBoxes(state, at).boxes;
    // Too high to jump over, as in Minecraft.
    case 'fence': return [[6, 0, 6, 10, 24, 10], ...fenceArms(state, at).map((s) => {
      const b = [6, 0, 6, 10, 24, 10];
      b[[0, 0, 2, 5, 0, 3][s]!] = s & 1 ? 16 : 0;
      return b;
    })];
    case 'trapdoor': return data & 4 ? NOTHING : [against(data & 8 ? 1 : 0, 3)];
    case 'bed': return [[0, 0, 0, 16, 9, 16]];
    case 'chest': return [[1, 0, 1, 15, 14, 15]];
    case 'cactus': return [[1, 0, 1, 15, 16, 15]];
    case 'box': return PRESSURE_PLATES.includes(id) || id === SNOW ? NOTHING : [model.box!];
    // Doors and gates too: there is no way to open them here.
    default: return NOTHING;
  }
}

/** All solid boxes that may touch the given space. */
export function boxesIn(space: Box, stateAt: StateAt): Box[] {
  const found: Box[] = [];
  const [x0, y0, z0, x1, y1, z1] = space.map(Math.floor) as [number, number, number, number, number, number];
  // One lower, because fences are higher than their block.
  for (let y = y0 - 1; y <= y1; y++) for (let z = z0; z <= z1; z++) for (let x = x0; x <= x1; x++) {
    const state = stateAt(x, y, z);
    if (state === 0) continue;
    const parts = solidParts(state, (side) => stateAt(
      x + (side === 4 ? -1 : side === 5 ? 1 : 0), y + (side === 0 ? -1 : side === 1 ? 1 : 0), z + (side === 2 ? -1 : side === 3 ? 1 : 0)));
    for (const p of parts) found.push([x + p[0]! / 16, y + p[1]! / 16, z + p[2]! / 16, x + p[3]! / 16, y + p[4]! / 16, z + p[5]! / 16]);
  }
  return found;
}

const BEDROCK = 7 << 4;
const REGION_CHUNKS = 32;

/** The chunks around the walker. */
export class NearbyBlocks {
  #regions: Map<string, Blob>;
  #blocksWide: number;
  /** Null while it is being read. */
  #chunks = new Map<string, Chunk | null>();

  /** @param blocksWide the size of the city: its edge is a wall. */
  constructor(regions: Map<string, Blob>, blocksWide: number) {
    this.#regions = regions;
    this.#blocksWide = blocksWide;
  }

  /** Reads what is missing within some chunks of a place, and forgets what is far away. */
  async load(x: number, z: number, radius: number): Promise<void> {
    const [cx, cz] = [Math.floor(x / 16), Math.floor(z / 16)];
    const most = this.#blocksWide / 16;
    const missing = new Map<string, Set<string>>();
    for (let a = Math.max(0, cx - radius); a <= Math.min(most - 1, cx + radius); a++) {
      for (let b = Math.max(0, cz - radius); b <= Math.min(most - 1, cz + radius); b++) {
        const key = `${a},${b}`;
        if (this.#chunks.has(key)) continue;
        this.#chunks.set(key, null);
        const region = `${Math.floor(a / REGION_CHUNKS)},${Math.floor(b / REGION_CHUNKS)}`;
        if (!missing.has(region)) missing.set(region, new Set());
        missing.get(region)!.add(key);
      }
    }
    for (const key of this.#chunks.keys()) {
      const [a, b] = key.split(',').map(Number) as [number, number];
      if (Math.max(Math.abs(a - cx), Math.abs(b - cz)) > radius + 4) this.#chunks.delete(key);
    }
    await Promise.all([...missing].map(async ([region, keys]) => {
      const [rx, rz] = region.split(',').map(Number) as [number, number];
      const got = new Map<string, Chunk>();
      const file = this.#regions.get(region);
      try {
        if (file) await readRegion(file, (a, b) => keys.has(`${rx * REGION_CHUNKS + a},${rz * REGION_CHUNKS + b}`), (c) => { got.set(`${c.x},${c.z}`, c); });
      } catch (e) {
        for (const key of keys) this.#chunks.delete(key);
        throw e;
      }
      // A chunk that the file does not have is empty.
      for (const key of keys) this.#chunks.set(key, got.get(key) ?? { x: 0, z: 0, sections: [] });
    }));
  }

  /** Whether everything a walker at this place could touch is known. */
  ready(x: number, z: number): boolean {
    for (const a of [x - 2, x + 2]) for (const b of [z - 2, z + 2]) {
      if (a < 0 || b < 0 || a >= this.#blocksWide || b >= this.#blocksWide) continue;
      if (!this.#chunks.get(`${Math.floor(a / 16)},${Math.floor(b / 16)}`)) return false;
    }
    return true;
  }

  stateAt: StateAt = (x, y, z) => {
    if (y < 0 || x < 0 || z < 0 || x >= this.#blocksWide || z >= this.#blocksWide) return BEDROCK;
    const section = this.#chunks.get(`${x >> 4},${z >> 4}`)?.sections.find((s) => s.y === y >> 4);
    if (!section) return 0;
    const i = (x & 15) + (z & 15) * 16 + (y & 15) * 256;
    return (section.blocks[i]! << 4) | ((section.data[i >> 1]! >> ((i & 1) * 4)) & 15);
  };
}
