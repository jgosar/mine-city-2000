import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Kind, OUTSIDE, ROOM, VOID, faces, kind } from '../src/blocks.ts';
import { closeUnderground, simplify } from '../src/grid.ts';
import type { Grid } from '../src/grid.ts';
import { Group, TILE_INFO, buildMesh } from '../src/mesher.ts';
import type { Mesh } from '../src/mesher.ts';
import { cellAt, testGrid } from './helpers.ts';

/** Every cube face of a mesh as "x,y,z,side,layer" of single cells, in region coordinates. */
function unmerge(mesh: Mesh, tileCells: number): string[] {
  const out: string[] = [];
  for (let tile = 0; tile < 64; tile++) {
    const info = tile * TILE_INFO;
    for (let i = mesh.tiles[info]!; i < mesh.tiles[info + Group.Model]!; i++) {
      const [a, b] = [mesh.quads[i * 2]!, mesh.quads[i * 2 + 1]!];
      const side = (a >>> 20) & 7;
      for (let v = 0; v <= ((a >>> 27) & 15); v++) for (let u = 0; u <= ((a >>> 23) & 15); u++) {
        const x = (a & 63) + (tile & 7) * tileCells + (side < 4 ? u : 0);
        const y = ((a >>> 6) & 255) + (side < 2 ? 0 : v);
        const z = ((a >>> 14) & 63) + (tile >> 3) * tileCells + (side < 2 ? v : side < 4 ? 0 : u);
        out.push(`${x},${y},${z},${side},${b & 1023}`);
      }
    }
  }
  return out;
}

/** The faces that should be there, found the slow and obvious way. */
function expected(grid: Grid): Set<string> {
  const out = new Set<string>();
  const { size, height, cells } = grid;
  const step = [-size * size, size * size, -size, size, -1, 1];
  for (let y = 0; y < height; y++) for (let z = 0; z < 512; z++) for (let x = 0; x < 512; x++) {
    const i = cellAt(grid, x, y, z);
    const s = cells[i]!;
    if (kind[s] === Kind.Air || kind[s] === Kind.Model || s === OUTSIDE) continue;
    for (let side = 0; side < 6; side++) {
      if (y === 0 && side === 0) continue;
      const n = y === height - 1 && side === 1 ? 0 : cells[i + step[side]!]!;
      if (kind[n] === Kind.Solid) continue;
      if (s === VOID && (n !== OUTSIDE || side < 2)) continue;
      if (kind[s] !== Kind.Solid && n >> 4 === s >> 4 && !(s >> 4 === 18 && side % 2 === 1)) continue;
      out.add(`${x},${y},${z},${side},${faces[s * 6 + side]}`);
    }
  }
  return out;
}

test('merged faces cover exactly the faces of the single blocks, once', () => {
  const grid = testGrid();
  closeUnderground(grid);
  const mesh = buildMesh(grid, 1);
  const got = unmerge(mesh, 64);
  const want = expected(grid);
  assert.equal(new Set(got).size, got.length, 'a face is drawn twice');
  assert.equal(got.length, want.size);
  for (const face of got) assert.ok(want.has(face), face);
  assert.ok(mesh.quads.length / 2 < want.size / 2, 'hardly anything was merged');
});

test('the hollow under the terrain is closed, rooms and the outside are not', () => {
  const grid = testGrid();
  closeUnderground(grid);
  const at = (x: number, y: number, z: number) => grid.cells[cellAt(grid, x, y, z)];
  assert.equal(at(100, 1, 100), VOID);
  assert.equal(at(24, 20, 24), 0, 'inside of the house');
  assert.equal(at(64, 16, 64), 0, 'under the leaves');
  assert.equal(at(100, 40, 100), 0);
});

test('simplified versions fill rooms, keep the outline and show no face of a filled room', () => {
  const grid = testGrid();
  const half = simplify(grid, closeUnderground(grid));
  assert.equal(half.cells[cellAt(half, 12, 10, 12)], ROOM);
  assert.equal(half.cells[cellAt(half, 10, 10, 10)]! >> 4, 35);
  assert.equal(half.cells[cellAt(half, 12, 13, 12)], 0, 'above the house');
  const quarter = simplify(half, null);
  assert.equal(quarter.size, 130);
  for (const [g, scale] of [[half, 2], [quarter, 4]] as const) {
    const mesh = buildMesh(g, scale);
    assert.ok(mesh.quads.length > 0);
    const seen = unmerge(mesh, 64 / scale);
    assert.equal(new Set(seen).size, seen.length);
  }
});

test('small shapes are emitted as models: a chest has five visible sides on the floor', () => {
  const grid = testGrid();
  closeUnderground(grid);
  const { tiles } = buildMesh(grid, 1);
  assert.equal((tiles[Group.Model + 1]! - tiles[Group.Model]!) / 2, 5);
});
