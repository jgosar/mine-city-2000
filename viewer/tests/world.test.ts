import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { UnsupportedWorldError, readRegion } from '../src/anvil.ts';
import type { Chunk } from '../src/anvil.ts';
import { knownIds } from '../src/blocks.ts';
import { findWorlds, worldsFromFiles } from '../src/open.ts';
import { layersFrom, mipmaps, plainLayers, readPack } from '../src/textures.ts';
import { readZip } from '../src/zip.ts';
import { chunkNbt, regionFile } from './helpers.ts';

const repo = fileURLToPath(new URL('../../', import.meta.url));
const read = async (blob: Blob, wanted = (_x: number, _z: number) => true) => {
  const chunks: Chunk[] = [];
  await readRegion(blob, wanted, (c) => chunks.push(c));
  return chunks;
};

test('reads block ids and data from a region file and skips everything else', async () => {
  const blocks = new Uint8Array(4096).map((_, i) => i % 251);
  const data = new Uint8Array(2048).map((_, i) => (i * 7) & 255);
  const file = regionFile([
    { x: 33, z: 2, nbt: chunkNbt(33, 2, [{ y: 3, blocks, data }]) },
    { x: 40, z: 5, nbt: chunkNbt(40, 5, []) },
  ]);
  const chunks = await read(file);
  assert.deepEqual(chunks.map((c) => [c.x, c.z, c.sections.length]).sort(), [[33, 2, 1], [40, 5, 0]]);
  const section = chunks.find((c) => c.x === 33)!.sections[0]!;
  assert.equal(section.y, 3);
  assert.deepEqual(section.blocks, blocks);
  assert.deepEqual(section.data, data);
  assert.equal((await read(file, (x) => x === 8)).length, 1);
});

test('a region file that is cut off is an error, not an empty city', async () => {
  const noise = new Uint8Array(4096).map((_, i) => (i * i * 31) >> 3);
  const file = regionFile([{ x: 0, z: 0, nbt: chunkNbt(0, 0, [{ y: 0, blocks: noise, data: new Uint8Array(2048) }]) }]);
  await assert.rejects(read(file.slice(0, 8192 + 300)), /cut off/);
});

test('refuses worlds that a newer Minecraft has rewritten', async () => {
  const palette = Buffer.concat([Buffer.from([9, 0, 7]), Buffer.from('Palette'), Buffer.from([10, 0, 0, 0, 0])]);
  const nbt = chunkNbt(0, 0, [{ y: 0, blocks: new Uint8Array(4096), data: new Uint8Array(2048) }], palette);
  await assert.rejects(read(regionFile([{ x: 0, z: 0, nbt }])), UnsupportedWorldError);
});

test('finds the worlds in a selection and leaves out other dimensions', async () => {
  const names = ['saves/a/level.dat', 'saves/a/region/r.0.0.mca', 'saves/a/region/r.-1.3.mca', 'saves/a/DIM-1/region/r.0.0.mca', 'saves/b/region/r.0.0.mca', 'saves/b/region/r.0.0.mcr'];
  const worlds = await findWorlds(names.map((path) => ({ path, open: async () => new Blob([]) })), 'x');
  assert.deepEqual(worlds.map((w) => [w.name, [...w.regions.keys()]]), [['a', ['0,0', '-1,3']], ['b', ['0,0']]]);
  const bare = await findWorlds([{ path: 'r.0.0.mca', open: async () => new Blob([]) }], 'fallback');
  assert.equal(bare[0]!.name, 'fallback');
});

test('opens the golden world zip', async () => {
  const bytes = fs.readFileSync(`${repo}MineCity2000.Tests/Fixtures/baseline/default.zip`);
  const [world] = await worldsFromFiles([new File([bytes], 'default.zip')]);
  assert.equal(world!.name, 'default');
  assert.equal(world!.regions.size, 32);
  const chunks = await read(world!.regions.get('0,-1')!);
  // The border: a wall of obsidian, one block thick, 512 long and 256 high.
  let obsidian = 0;
  for (const c of chunks) for (const s of c.sections) for (const id of s.blocks) if (id === 49) obsidian++;
  assert.equal(obsidian, 512 * 256);
});

test('damaged and wrong zips give a readable error', async () => {
  await assert.rejects(readZip(new Blob(['no zip at all, just some text'])), /not a zip/);
  const bytes = fs.readFileSync(`${repo}MineCity2000.Tests/Fixtures/baseline/default.zip`);
  await assert.rejects(readPack(new File([bytes], 'default.zip')), /no terrain\.png/);
});

test('every block used by a building model has a look of its own', async () => {
  const unknown = new Set<number>();
  const files = fs.readdirSync(`${repo}buildings`).filter((f) => f.endsWith('.mca'));
  assert.ok(files.length > 100);
  for (const f of files) {
    for (const c of await read(new Blob([fs.readFileSync(`${repo}buildings/${f}`)]))) {
      for (const s of c.sections) for (const id of s.blocks) if (!knownIds.has(id)) unknown.add(id);
    }
  }
  assert.deepEqual([...unknown], []);
});

test('texture layers: tiles are cut out, tinted and scaled down', () => {
  const picture = (size: number) => {
    const data = new Uint8ClampedArray(size * size * 4);
    for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
      const tile = Math.floor(x / (size / 16)) + 16 * Math.floor(y / (size / 16));
      data.set([tile, 100, 200, 255], (y * size + x) * 4);
    }
    return { width: size, height: size, data };
  };
  for (const size of [256, 512]) {
    const layers = layersFrom({ terrain: picture(size), chest: null, largeChest: null, grass: null, foliage: null });
    assert.deepEqual([...layers.subarray(35 * 1024 + 500 * 0, 35 * 1024 + 4)], [35, 100, 200, 255]);
    assert.deepEqual([...layers.subarray(255 * 1024 - 4, 255 * 1024)], [254, 100, 200, 255]);
  }
  const levels = mipmaps(plainLayers());
  assert.deepEqual(levels.map((l) => l.length), [16, 8, 4, 2, 1].map((s) => s * s * 4 * (plainLayers().length / 1024)));
});
