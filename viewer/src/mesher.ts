// Turns a grid into quads. Neighbouring faces that look the same are merged into one quad, within 16 x 16 cells.
import { Kind, OUTSIDE, ROOM, VOID, faces, farFaces, farSolid, kind, models, turned } from './blocks.ts';
import { Bin } from './grid.ts';
import type { Grid } from './grid.ts';
import { emitModel } from './shapes.ts';

/** Each tile's quads are sorted into these groups, in this order. Opaque and cutout ones per side, 0..5. */
export const Group = { Opaque: 0, Cutout: 6, CutoutInner: 12, Translucent: 13, Model: 14, count: 15 } as const;

/** Blocks along the side of a tile, the unit for choosing the level of detail. */
export const TILE = 64;
/** Per tile: the start of each group and the end of the last (in quad slots), then the lowest and highest block. */
export const TILE_INFO = Group.count + 3;

export interface Mesh {
  /** Two words per slot. A cube face takes one slot, a model face two. Layout: see the shaders in renderer.ts. */
  quads: Uint32Array<ArrayBuffer>;
  /** TILE_INFO numbers for each of the 8 x 8 tiles of the region, row by row. */
  tiles: Uint32Array<ArrayBuffer>;
}

export class Words {
  data = new Uint32Array(4096);
  length = 0;

  push(a: number, b: number): void {
    if (this.length + 2 > this.data.length) {
      const bigger = new Uint32Array(this.data.length * 2);
      bigger.set(this.data);
      this.data = bigger;
    }
    this.data[this.length++] = a;
    this.data[this.length++] = b;
  }
}

const isWater = (state: number) => state >> 4 === 8 || state >> 4 === 9;

// Key bits of a face in the merge mask; faces with equal keys can be merged.
const AO_SHIFT = 10;
const DROP = 1 << 18;
const TURNED = 1 << 19;
const PRESENT = 1 << 20;
const GROUP_SHIFT = 21;
const OPEN_CORNERS = 0xff; // ambient occlusion: 2 bits per corner, 3 is unshaded

/** @param scale blocks per cell: 1 for full detail, 2 and 4 for the simplified grids. */
export function buildMesh(grid: Grid, scale: number): Mesh {
  const { size, rim, height, cells, bins } = grid;
  const layer = size * size;
  const across = size / rim;
  const full = scale === 1;
  const look = full ? faces : farFaces;

  // What each state is at this level: simplified grids know no holes and no models.
  const kinds = new Uint8Array(4096);
  for (let s = 0; s < 4096; s++) {
    kinds[s] = full ? kind[s]! : !farSolid[s] ? Kind.Air : kind[s] === Kind.Translucent ? Kind.Translucent : Kind.Solid;
  }
  kinds[0] = Kind.Air;
  kinds[OUTSIDE] = Kind.Air;

  const step = [-layer, layer, -size, size, -1, 1];
  // The two directions along the face, per side.
  const alongU = [1, 1, 1, 1, size, size];
  const alongV = [size, size, layer, layer, layer, layer];

  const tileCells = TILE / scale;
  const groups = Array.from({ length: Group.count }, () => new Words());
  const out = new Words();
  const tiles = new Uint32Array(64 * TILE_INFO);
  const masks = new Int32Array(6 * 16 * 256);
  const used = new Uint8Array(6 * 16);

  /** 1 for a cell that casts shade. Beyond the grid the lookup gives undefined, which does not. */
  const solid = (i: number): number => (kinds[cells[i]!] === Kind.Solid ? 1 : 0);
  const occlusion = (front: number, side: number): number => {
    const u = alongU[side]!;
    const v = alongV[side]!;
    const u0 = solid(front - u);
    const u1 = solid(front + u);
    const v0 = solid(front - v);
    const v1 = solid(front + v);
    const c0 = solid(front - u - v);
    const c1 = solid(front + u - v);
    const c2 = solid(front - u + v);
    const c3 = solid(front + u + v);
    if (u0 + u1 + v0 + v1 + c0 + c1 + c2 + c3 === 0) return OPEN_CORNERS;
    return (u0 & v0 ? 0 : 3 - u0 - v0 - c0) | ((u1 & v0 ? 0 : 3 - u1 - v0 - c1) << 2)
      | ((u0 & v1 ? 0 : 3 - u0 - v1 - c2) << 4) | ((u1 & v1 ? 0 : 3 - u1 - v1 - c3) << 6);
  };

  /** True for a solid bin between solid bins. Below the world counts as solid; the rim never does at the city's edge. */
  const buried = (bin: number): boolean => {
    for (const d of [-1, 1, -across, across, across * across, -across * across]) {
      const other = bin + d < 0 ? Bin.Solid : bins[bin + d];
      if (other !== Bin.Solid && other !== Bin.Void) return false;
    }
    return true;
  };

  /** One 16 x 16 x 16 block of cells; (tx, ty, tz) is its position within the tile. */
  const section = (gx: number, gz: number, tx: number, ty: number, tz: number, sizeXZ: number, sizeY: number): boolean => {
    let any = false;
    const origin = gx + gz * size + ty * layer;
    for (let by = 0; by < sizeY; by += rim) for (let bz = 0; bz < sizeXZ; bz += rim) for (let bx = 0; bx < sizeXZ; bx += rim) {
      const [binX, binZ] = [(gx + bx) / rim, (gz + bz) / rim];
      const bin = binX + binZ * across + ((ty + by) / rim) * across * across;
      const content = bins[bin];
      if (content === Bin.Air) continue;
      // The hollow is only visible at the edge of the city, which is next to the rim.
      if (content === Bin.Void && binX > 1 && binZ > 1 && binX < across - 2 && binZ < across - 2) continue;
      if (content === Bin.Solid && buried(bin)) { any = true; continue; }
      for (let y = by; y < by + rim; y++) for (let z = bz; z < bz + rim; z++) {
        let i = origin + bx + z * size + y * layer;
        for (let x = bx; x < bx + rim; x++, i++) {
          const state = cells[i]!;
          const k = kinds[state]!;
          if (k === Kind.Air || state === ROOM) continue;
          if (state !== VOID) any = true;
          if (k === Kind.Model) {
            emitModel(groups[Group.Model]!, models[state]!, state, cells, i, size, tx + x, ty + y, tz + z);
            continue;
          }
          for (let side = 0; side < 6; side++) {
            if (side === 0 && ty + y === 0) continue; // the underside of the world
            const n = i + step[side]!;
            const other = side === 1 && ty + y === height - 1 ? 0 : cells[n]!;
            const otherKind = kinds[other]!;
            let inner = false;
            if (state === VOID) {
              if (other !== OUTSIDE || side < 2) continue;
            } else if (otherKind === Kind.Solid) {
              // Where two tiles meet they may be drawn at different detail; a face there hides the gap.
              if (full || side < 2 || k !== Kind.Solid) continue;
              const edge = side === 2 ? tz + z === 0 : side === 3 ? tz + z === tileCells - 1 : side === 4 ? tx + x === 0 : tx + x === tileCells - 1;
              if (!edge || ty + y === height - 1 || kinds[cells[i + layer]!] === Kind.Solid) continue;
            } else if (k !== Kind.Solid && (other >> 4 === state >> 4 || (isWater(state) && isWater(other)))) {
              // Glass and water hide the faces between equal blocks; leaves show them, once for both directions.
              if (state >> 4 !== 18 || (side & 1) === 0) continue;
              inner = true;
            }
            const drop = full && isWater(state) && !(ty + y < height - 1 && isWater(cells[i + layer]!)) && side !== 0;
            const ao = full && k === Kind.Solid && other !== OUTSIDE ? occlusion(n, side) : OPEN_CORNERS;
            const group = k === Kind.Translucent ? Group.Translucent : inner ? Group.CutoutInner : (k === Kind.Cutout ? Group.Cutout : Group.Opaque) + side;
            const at = side < 2 ? y * 256 + z * 16 + x : side < 4 ? z * 256 + y * 16 + x : x * 256 + y * 16 + z;
            masks[side * 4096 + at] = look[state * 6 + side]! | (ao << AO_SHIFT) | (drop ? DROP : 0)
              | (turned[state * 6 + side] ? TURNED : 0) | PRESENT | (group << GROUP_SHIFT);
            used[side * 16 + (at >> 8)] = 1;
          }
        }
      }
    }
    for (let slice = 0; slice < 96; slice++) {
      if (used[slice] === 0) continue;
      used[slice] = 0;
      merge(slice, tx, ty, tz);
    }
    return any;
  };

  const merge = (slice: number, tx: number, ty: number, tz: number) => {
    const side = slice >> 4;
    const depth = slice & 15;
    const base = slice * 256;
    for (let v = 0; v < 16; v++) {
      for (let u = 0; u < 16; u++) {
        const at = base + v * 16 + u;
        const key = masks[at]!;
        if (key === 0) continue;
        // Shading may only be stretched in a direction in which it does not change.
        const a0 = (key >> 10) & 3;
        const a1 = (key >> 12) & 3;
        const a2 = (key >> 14) & 3;
        const a3 = (key >> 16) & 3;
        let w = 1;
        if (a0 === a1 && a2 === a3) while (u + w < 16 && masks[at + w] === key) w++;
        let h = 1;
        // The lowered edge of a water surface belongs to its top row only.
        if (a0 === a2 && a1 === a3 && !(key & DROP && side > 1)) {
          grow: while (v + h < 16) {
            for (let k = 0; k < w; k++) if (masks[at + h * 16 + k] !== key) break grow;
            h++;
          }
        }
        for (let b = 0; b < h; b++) masks.fill(0, at + b * 16, at + b * 16 + w);
        const x = side < 4 ? tx + u : tx + depth;
        const y = side < 2 ? ty + depth : ty + v;
        const z = side < 2 ? tz + v : side < 4 ? tz + depth : tz + u;
        groups[key >> GROUP_SHIFT]!.push(
          (x | (y << 6) | (z << 14) | (side << 20) | ((w - 1) << 23) | ((h - 1) << 27) | (key & TURNED ? 1 << 31 : 0)) >>> 0,
          key & 0x7ffff, // layer, occlusion, drop
        );
        u += w - 1;
      }
    }
  };

  const stepXZ = Math.min(16, tileCells);
  for (let tile = 0; tile < 64; tile++) {
    const cx = rim + (tile & 7) * tileCells;
    const cz = rim + (tile >> 3) * tileCells;
    let low = height;
    let high = 0;
    for (let y = 0; y < height; y += 16) {
      const sizeY = Math.min(16, height - y);
      for (let z = 0; z < tileCells; z += stepXZ) {
        for (let x = 0; x < tileCells; x += stepXZ) {
          if (section(cx + x, cz + z, x, y, z, stepXZ, sizeY)) {
            low = Math.min(low, y);
            high = Math.max(high, y + sizeY);
          }
        }
      }
    }
    const info = tile * TILE_INFO;
    for (let g = 0; g < Group.count; g++) {
      const words = groups[g]!;
      tiles[info + g] = out.length / 2;
      for (let i = 0; i < words.length; i += 2) out.push(words.data[i]!, words.data[i + 1]!);
      words.length = 0;
    }
    tiles[info + Group.count] = out.length / 2;
    tiles[info + Group.count + 1] = Math.min(low, high) * scale;
    tiles[info + Group.count + 2] = high * scale;
  }
  return { quads: out.data.slice(0, out.length), tiles };
}

/** The height of the ground or roof for every 4 x 4 blocks, for finding what the camera looks at. */
export function heightMap(quarter: Grid): Uint8Array<ArrayBuffer> {
  const { size, rim, height, cells } = quarter;
  const n = size - 2 * rim;
  const map = new Uint8Array(n * n);
  for (let z = 0; z < n; z++) {
    for (let x = 0; x < n; x++) {
      let y = height - 1;
      while (y > 0 && (cells[x + rim + (z + rim) * size + y * size * size]! === 0)) y--;
      map[x + z * n] = Math.min(255, (y + 1) * 4);
    }
  }
  return map;
}

