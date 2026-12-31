import assert from 'node:assert/strict';
import fs from 'node:fs';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import type { TestContext } from 'node:test';
import { gunzipSync } from 'node:zlib';
import { chunkNbt, regionFile } from '../../viewer/tests/helpers.ts';
import { byKey, idsInCity } from '../catalog.ts';
import { GROUND, readModel } from '../model.ts';
import { decodePng, encodePng, picture } from '../png.ts';
import type { Picture } from '../png.ts';
import { render } from '../render.ts';
import { createServer } from '../server.ts';
import { createSketch, frontView, rightView, topView } from '../sketch.ts';
import { checkSnapshot, saveSnapshot } from '../snapshot.ts';
import { decodeSprite, mirror, restoreWhite } from '../sprites.ts';
import { Refusal, Worlds, renameLevel } from '../worlds.ts';

const GAS = byKey.get('124')!; // 1x1
const SHOP = byKey.get('148')!; // 2x2, without a model when this was written

function temporary(t: TestContext): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mc2k-tool-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

type Block = readonly [x: number, y: number, z: number, id: number, data?: number];

/** A region file with size x size chunks that hold the given blocks. */
async function region(size: number, blocks: readonly Block[], extra?: Buffer<ArrayBuffer>): Promise<Buffer<ArrayBuffer>> {
  const chunks = [];
  for (let x = 0; x < size; x++) {
    for (let z = 0; z < size; z++) {
      const sections = Array.from({ length: 16 }, (_, y) => ({ y, blocks: new Uint8Array(4096), data: new Uint8Array(2048) }));
      for (const [bx, by, bz, id, data = 0] of blocks) {
        if (bx >> 4 !== x || bz >> 4 !== z) continue;
        const i = (bx & 15) + (bz & 15) * 16 + (by & 15) * 256;
        const section = sections[by >> 4]!;
        section.blocks[i] = id;
        section.data[i >> 1]! |= data << ((i & 1) * 4);
      }
      chunks.push({ x, z, nbt: chunkNbt(x, z, sections, extra) });
    }
  }
  return Buffer.from(await regionFile(chunks).arrayBuffer());
}

const colourAt = (p: Picture, x: number, y: number) => [...p.data.subarray((y * p.width + x) * 4, (y * p.width + x) * 4 + 4)];
const isSet = (p: Picture, x: number, y: number) => p.data[(y * p.width + x) * 4 + 3] === 255;
const countSet = (p: Picture) => Array.from({ length: p.width * p.height }, (_, i) => p.data[4 * i + 3]).filter((a) => a === 255).length;

/** The ground of a building as SimCity draws it: the edges climb a pixel every two columns, with a tip of two columns. */
function diamond(width: number, wall = 0): Picture {
  const middle = width / 2;
  const p = picture(width, middle + 1 + wall);
  for (let x = 0; x < width; x++) {
    const rise = x < middle ? (middle - x) >> 1 : (x - middle + 1) >> 1;
    for (let y = rise; y < p.height - rise; y++) p.data.set([x, y, 1, 255], (y * width + x) * 4);
  }
  return p;
}

test('PNG files can be read back', () => {
  const p = diamond(32);
  assert.deepEqual(decodePng(encodePng(p)), p);
  assert.throws(() => decodePng(Buffer.from('not a picture')), /not a PNG/);
});

test('sprites: skipped, padded and empty runs', () => {
  const palette = new Uint8Array(768).map((_, i) => Math.floor(i / 3));
  const file = Buffer.from([
    0xff, // something before the sprite
    8, 1, 1, 3, 0, 0, 1, 4, 7, 0, // skip 1, nothing, one pixel and its padding
    6, 1, 3, 4, 4, 5, 6, 0,
    0, 2,
  ]);
  const p = decodeSprite(file, 1, 3, 3, palette);
  assert.deepEqual([0, 1, 2].map((x) => isSet(p, x, 0)), [false, true, false]);
  assert.deepEqual(colourAt(p, 1, 0), [7, 7, 7, 255]);
  assert.deepEqual([0, 1, 2].map((x) => colourAt(p, x, 1)[0]), [4, 5, 6]);
  assert.deepEqual([0, 1, 2].map((x) => isSet(p, x, 2)), [false, false, false]);
  assert.deepEqual(colourAt(mirror(p), 0, 1), [6, 6, 6, 255]);
});

test('sprites: white details are put back, real gaps stay open', () => {
  const rows = [
    '..............',
    '.############.',
    '.#o###o######.', // o: details
    '.#############',
    '.#      ######', // spaces: 18 pixels, too large for a detail
    '.#      ######',
    '.#      ######',
    '.#########x##.', // x: touches the outside diagonally
    '.########## ..',
  ];
  const sprite = picture(14, rows.length);
  rows.forEach((row, y) => [...row].forEach((c, x) => { if (c === '#') sprite.data.set([9, 9, 9, 255], (y * 14 + x) * 4); }));
  const restored = restoreWhite(sprite);
  const white = rows.flatMap((_, y) => Array.from({ length: 14 }, (_, x) => [x, y] as const)).filter(([x, y]) => colourAt(restored, x, y).join() === '255,255,255,255');
  assert.deepEqual(white, [[2, 2], [6, 2]]);
  assert.equal(countSet(restored), countSet(sprite) + white.length);
});

test('sketch: the walls come out exactly level, also for the widest building', () => {
  for (const width of [32, 64, 96, 128]) {
    const sprite = diamond(width, 20);
    const lowest = (p: Picture, x: number) => { let y = p.height - 1; while (!isSet(p, x, y)) y--; return y; };
    // The picture around the building is skewed as well, so rows are counted from the building's own bottom.
    const bottom = (p: Picture, from: number) => new Set(Array.from({ length: width / 2 }, (_, i) => {
      let y = p.height - 1;
      while (y >= 0 && !(isSet(p, from + i, y))) y--;
      return y;
    }));
    assert.equal(bottom(frontView(sprite), 0).size, 1, `front of ${width}`);
    assert.equal(bottom(rightView(sprite), width / 2).size, 1, `right side of ${width}`);
    assert.notEqual(lowest(frontView(sprite), width / 2), lowest(frontView(sprite), width - 1));
  }
});

test('sketch: no pixel gets lost, and the ground becomes a square', () => {
  const sprite = diamond(128, 9);
  for (const view of [frontView, rightView, topView]) assert.equal(countSet(view(sprite)), countSet(sprite), view.name);

  const plan = topView(diamond(64));
  const columns = Array.from({ length: plan.width }, (_, x) => x).filter((x) => Array.from({ length: plan.height }, (_, y) => y).some((y) => isSet(plan, x, y)));
  const rows = Array.from({ length: plan.height }, (_, y) => y).filter((y) => Array.from({ length: plan.width }, (_, x) => x).some((x) => isSet(plan, x, y)));
  // A row more than 32, because SimCity's diamonds are that much higher than wide, and a column more on top of that, because
  // their edges move in steps of two pixels: made upright, they zigzag by one.
  assert.ok(rows.length === 33 && columns.length === 34, `${columns.length} x ${rows.length}`);
  assert.ok(createSketch(sprite).height > 0);
});

test('models: the markings under the ground are left out, as in the converter', async () => {
  const model = await readModel(await region(1, [[0, 5, 0, 7], [1, 5, 0, 35], [2, 5, 0, 35, 15], [3, 5, 0, 35, 14], [4, 15, 0, 35], [5, 15, 0, 7]]), 1);
  assert.deepEqual([...model.blocks].filter(Boolean).sort((a, b) => a - b), [7 * 16, 35 * 16, 35 * 16 + 14]);
  await assert.rejects(readModel(await region(1, []), 2), /whole building/);
});

test('render: one block is one pixel, seen from the front and from the back', async () => {
  const west: Block = [0, GROUND, 15, 35, 14]; // red, at the left corner of SimCity's view
  const east: Block = [15, GROUND, 0, 35, 11]; // blue, at the right corner
  const model = await readModel(await region(1, [west, east]), 1);
  const front = render(model);
  const back = render(model, { view: 'back' });
  assert.deepEqual([front.width, front.height], [32, 17]);
  const side = (p: Picture, left: boolean) => {
    const sum = [0, 0, 0];
    for (let y = 0; y < p.height; y++) for (let x = left ? 0 : 16; x < (left ? 16 : 32); x++) colourAt(p, x, y).slice(0, 3).forEach((v, i) => { sum[i]! += v; });
    return sum[0]! > sum[2]! ? 'red' : 'blue';
  };
  assert.deepEqual([side(front, true), side(front, false), side(back, true), side(back, false)], ['red', 'blue', 'blue', 'red']);
  assert.equal(countSet(render(await readModel(await region(1, []), 1))), 0);
});

test('visual test: one changed block is noticed, on the front and on the back', async (t) => {
  const dir = temporary(t);
  const options = { renders: path.join(dir, 'renders'), failures: path.join(dir, 'failures') };
  const blocks: Block[] = [];
  for (let x = 0; x < 16; x++) for (let z = 0; z < 16; z++) for (let y = GROUND; y < GROUND + 10; y++) blocks.push([x, y, z, 35, 0]);
  const withRed = async (...at: [number, number, number][]) => readModel(await region(1, blocks.map((b) => (at.some((p) => p.every((v, i) => v === b[i])) ? [b[0], b[1], b[2], 35, 14] as const : b))), 1);

  assert.match(checkSnapshot('124', await withRed(), options)!, /no picture/);
  saveSnapshot('124', await withRed(), options.renders);
  assert.equal(checkSnapshot('124', await withRed(), options), null);
  assert.match(checkSnapshot('124', await withRed([4, 20, 15]), options)!, /looks different/);
  assert.match(checkSnapshot('124', await withRed([4, 20, 0]), options)!, /looks different/);
  assert.ok(decodePng(fs.readFileSync(path.join(options.failures, '124.png'))).width > 0);
  assert.equal(checkSnapshot('124', await withRed([8, 20, 8]), options), null, 'blocks inside are not visible, which is a known limit');
});

test('cities: finds the building IDs', () => {
  const xbld = Buffer.from([2, 10, 11, 128 + 4, 200, 1, 12]);
  const segment = Buffer.concat([Buffer.from('XBLD'), Buffer.from([0, 0, 0, xbld.length]), xbld]);
  assert.deepEqual([...idsInCity(Buffer.concat([Buffer.alloc(12), segment]))], [10, 11, 200, 12]);
});

test('worlds: a missing building gets the empty template', async (t) => {
  const dir = temporary(t);
  const [buildings, renders, saves] = ['buildings', 'renders', 'saves'].map((name) => { fs.mkdirSync(path.join(dir, name)); return path.join(dir, name); }) as [string, string, string];
  const worlds = new Worlds(saves, { buildings, renders });
  const { folder } = await worlds.create(SHOP);
  assert.equal(folder, path.join(saves, 'mc2k-148'));
  assert.deepEqual(fs.readdirSync(saves), ['mc2k-148'], 'no temporary folders are left');
  assert.deepEqual(fs.readdirSync(path.join(folder, 'region')).sort(), ['r.-1.-1.mca', 'r.-1.0.mca', 'r.0.-1.mca', 'r.0.0.mca']);
  assert.ok(gunzipSync(fs.readFileSync(path.join(folder, 'level.dat'))).includes('148 Shop Ct'));
  assert.equal((await worlds.compare(SHOP)).differences, 0);
  await assert.rejects(worlds.import(SHOP), /Nothing has been built/);

  // Build something, and copy it back.
  const built = await region(2, [[3, GROUND, 3, 1], [20, 30, 20, 35, 14]]);
  fs.writeFileSync(path.join(folder, 'region', 'r.0.0.mca'), built);
  assert.equal((await worlds.import(SHOP)).isNew, true);
  assert.deepEqual(fs.readFileSync(path.join(buildings, '148.mca')), built);
  assert.deepEqual(fs.readdirSync(buildings), ['148.mca']);
  assert.deepEqual(fs.readdirSync(renders), ['148.png']);
});

test('worlds: an existing building is loaded, and starting over needs a confirmation', async (t) => {
  const dir = temporary(t);
  const model = await region(1, [[3, GROUND, 3, 1]]);
  fs.writeFileSync(path.join(dir, '124.mca'), model);
  const saves = path.join(dir, 'saves');
  fs.mkdirSync(saves);
  const worlds = new Worlds(saves, { buildings: dir, renders: dir });
  const { folder } = await worlds.create(GAS);
  const file = path.join(folder, 'region', 'r.0.0.mca');
  assert.deepEqual(fs.readFileSync(file), model);
  assert.deepEqual(await worlds.compare(GAS).then(({ differences, isNew }) => ({ differences, isNew })), { differences: 0, isNew: false });

  fs.writeFileSync(file, await region(1, [[3, GROUND, 3, 1], [4, GROUND, 3, 1]]));
  assert.equal((await worlds.compare(GAS)).differences, 1);
  await assert.rejects(worlds.create(GAS), (error: Refusal) => error instanceof Refusal && error.confirm);
  assert.equal((await worlds.compare(GAS)).differences, 1, 'the refused request changed nothing');
  await worlds.create(GAS, { replace: true });
  assert.equal((await worlds.compare(GAS)).differences, 0);
  assert.deepEqual(fs.readdirSync(saves), ['mc2k-124']);
});

test('worlds: other worlds and unreadable ones are refused', async (t) => {
  const saves = temporary(t);
  const worlds = new Worlds(saves, { buildings: saves, renders: saves });
  const foreign = path.join(saves, 'mc2k-124');
  fs.mkdirSync(path.join(foreign, 'region'), { recursive: true });
  fs.writeFileSync(path.join(foreign, 'region', 'r.0.0.mca'), 'mine');
  assert.equal(worlds.find(GAS), null);
  await assert.rejects(worlds.create(GAS, { replace: true }), (error: Refusal) => error instanceof Refusal && !error.confirm);
  await assert.rejects(worlds.import(GAS), Refusal);
  assert.equal(fs.readFileSync(path.join(foreign, 'region', 'r.0.0.mca'), 'utf8'), 'mine');

  const { folder } = await worlds.create(SHOP);
  const file = path.join(folder, 'region', 'r.0.0.mca');
  const palette = Buffer.concat([Buffer.from([3, 0, 7]), Buffer.from('Palette'), Buffer.alloc(4)]);
  fs.writeFileSync(file, await region(2, [[3, GROUND, 3, 1]], palette));
  await assert.rejects(worlds.import(SHOP), /1\.13 or newer/);
  fs.writeFileSync(file, 'cut off');
  await assert.rejects(worlds.import(SHOP), /cannot be read/);
  assert.equal(fs.existsSync(path.join(saves, '148.mca')), false);
});

test('level.dat: only the name and the date change', async () => {
  const { readZip } = await import('../../viewer/src/zip.ts');
  const zip = await readZip(new Blob([fs.readFileSync(path.join(import.meta.dirname, '..', 'template.zip'))]));
  const before = await zip.find((e) => e.name.endsWith('level.dat'))!.read();
  const now = 1_800_000_000_000;
  const after = gunzipSync(renameLevel(before, '125 B&B Inn', now));
  assert.equal(after.length, gunzipSync(before).length + '125 B&B Inn'.length - 'template'.length);
  const name = after.indexOf('LevelName') + 'LevelName'.length;
  assert.equal(after.toString('utf8', name + 2, name + 2 + after.readUInt16BE(name)), '125 B&B Inn');
  assert.equal(after.readBigInt64BE(after.indexOf('LastPlayed') + 'LastPlayed'.length), BigInt(now));
});

test('server: works without SimCity and Minecraft, and only for its own page', async (t) => {
  const server = createServer({ simcity: null, saves: null, sketches: temporary(t) });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const list = await (await fetch(`${base}/api/buildings`)).json() as { buildings: { key: string; model: number | null; sprite: boolean }[] };
  assert.equal(list.buildings.length, 256 + 14 + 2);
  assert.ok(list.buildings.find((b) => b.key === '147')!.model);
  assert.equal(list.buildings.some((b) => b.sprite), false);
  assert.equal((await fetch(`${base}/picture/model/147`)).headers.get('content-type'), 'image/png');
  assert.equal((await fetch(`${base}/picture/sprite/147`)).status, 404);
  assert.equal((await fetch(`${base}/picture/model/..%2F147`)).status, 404);
  assert.equal((await fetch(`${base}/picture/constructor/147`)).status, 404);

  const post = (headers: Record<string, string>) => fetch(`${base}/api/world/147`, { method: 'POST', headers });
  assert.equal((await post({})).status, 403);
  assert.equal((await post({ Origin: 'https://example.com' })).status, 403);
  const refused = await post({ Origin: base });
  assert.equal(refused.status, 409);
  assert.match((await refused.json() as { error: string }).error, /MINECRAFT_SAVES_DIR/);
});
