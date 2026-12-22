import assert from 'node:assert/strict';
import { test } from 'node:test';
import { NearbyBlocks, solidParts } from '../src/collision.ts';
import type { StateAt } from '../src/collision.ts';
import { Walker } from '../src/walker.ts';
import type { Steering } from '../src/walker.ts';
import { chunkNbt, regionFile } from './helpers.ts';

const EAST = Math.PI / 2;
const still: Steering = { ahead: 0, aside: 0, jump: false, run: false };
const ahead: Steering = { ...still, ahead: 1 };

/** A stone floor whose top is at y 10, plus the given blocks as "x,y,z": state. */
function place(blocks: Record<string, number> = {}): StateAt {
  return (x, y, z) => blocks[`${x},${y},${z}`] ?? (y < 10 ? 16 : 0);
}

/** The same block in a row across the way, so that nobody slips past. */
const row = (x: number, y: number, state: number) => Object.fromEntries([-1, 0, 1].map((z) => [`${x},${y},${z}`, state]));

function person(blocks: Record<string, number> = {}): Walker {
  const w = new Walker(0.5, 14, 0.5, place(blocks));
  w.land();
  return w;
}

function go(w: Walker, seconds: number, steering: Steering): number {
  let highest = w.y;
  for (let t = 0; t < seconds; t += 1 / 60) {
    w.update(1 / 60, EAST, steering);
    highest = Math.max(highest, w.y);
  }
  return highest;
}

const near = (a: number, b: number, tolerance = 0.01) => assert.ok(Math.abs(a - b) < tolerance, `${a} is not ${b}`);

test('lands on the floor and comes to rest there', () => {
  const w = person();
  near(w.y, 10);
  assert.equal(w.update(0.1, 0, still), false);
  near(w.y, 10);
});

test('is lifted out of the blocks when started inside of them', () => {
  const w = new Walker(0.5, 3, 0.5, place());
  w.land();
  near(w.y, 10);
});

test('walks 4.3 blocks per second and is stopped by a wall', () => {
  const w = person(row(8, 10, 16));
  go(w, 1, ahead);
  near(w.x, 4.8, 0.1);
  go(w, 3, { ...ahead, run: true });
  near(w.x, 7.7);
  near(w.y, 10);
});

test('slides along a wall that is met at an angle', () => {
  const w = new Walker(0.5, 10.5, 0.5, (x, y) => (y < 10 || x === 3 ? 16 : 0));
  w.land();
  go(w, 2, { ...ahead, aside: 1 });
  near(w.x, 2.7);
  assert.ok(w.z > 5);
});

test('a jump clears one block but not two', () => {
  near(go(person(), 1, { ...still, jump: true }), 11.27, 0.05);
  const one = person({ ...row(3, 10, 16), ...row(4, 10, 16) });
  go(one, 1, { ...ahead, jump: true });
  assert.ok(one.x > 2.8 && one.y >= 11, `stopped at ${one.x}, ${one.y}`);
  const two = person({ ...row(3, 10, 16), ...row(3, 11, 16) });
  go(two, 3, { ...ahead, jump: true });
  near(two.x, 2.7);
});

test('bumps its head on a low ceiling', () => {
  const w = new Walker(0.5, 10.1, 0.5, place({ '0,12,0': 16 }));
  w.land();
  near(go(w, 1, { ...still, jump: true }), 10.2);
});

test('walks up slabs and stairs without jumping, but not onto a bed or a full block', () => {
  const slab = person(row(3, 10, 44 << 4));
  assert.ok(go(slab, 2, ahead) > 10.49);
  assert.ok(slab.x > 5);
  const stairs = person({ ...row(3, 10, 53 << 4), ...row(4, 10, 16), ...row(5, 10, 16) });
  go(stairs, 1.05, ahead);
  near(stairs.y, 11);
  const bed = person(row(3, 10, 26 << 4));
  go(bed, 2, ahead);
  near(bed.x, 2.7);
});

test('fences cannot be jumped, doors can be walked through', () => {
  const fence = person(row(3, 10, 85 << 4));
  go(fence, 3, { ...ahead, jump: true });
  assert.ok(fence.x < 3.2);
  const door = person({ ...row(3, 10, (64 << 4) | 0), ...row(3, 11, (64 << 4) | 8) });
  go(door, 2, ahead);
  assert.ok(door.x > 5);
});

test('climbs a ladder and gets out of water', () => {
  const wall = Object.fromEntries([10, 11, 12, 13].flatMap((y) => [...Object.entries(row(3, y, 16)), [`2,${y},0`, (65 << 4) | 4]]));
  const ladder = person(wall);
  assert.ok(go(ladder, 4, ahead) > 13.9);
  assert.ok(ladder.x > 3);
  const pool: StateAt = (x, y) => (y < 7 ? 16 : x < 3 ? (y < 10 ? 9 << 4 : 0) : y < 10 ? 16 : 0);
  const swimmer = new Walker(0.5, 12, 0.5, pool);
  swimmer.land();
  assert.ok(swimmer.y > 8.9, 'starts at the surface');
  go(swimmer, 4, { ...ahead, jump: true });
  assert.ok(swimmer.x > 4 && swimmer.y >= 10, `${swimmer.x} ${swimmer.y}`);
});

test('a fast fall or a slow frame never goes through the floor', () => {
  const w = new Walker(0.5, 200, 0.5, place());
  for (let i = 0; i < 100; i++) w.update(0.1, 0, still);
  near(w.y, 10);
});

test('water, plants and torches are not solid; glass and leaves are', () => {
  const none = () => 0;
  for (const id of [0, 8, 9, 37, 50, 66, 83]) assert.equal(solidParts(id << 4, none).length, 0, String(id));
  for (const id of [1, 18, 20, 49]) assert.deepEqual(solidParts(id << 4, none), [[0, 0, 0, 16, 16, 16]], String(id));
});

test('reads the blocks around a place from the region files; the edge of the city is a wall', async () => {
  const blocks = new Uint8Array(4096);
  const data = new Uint8Array(2048);
  blocks[5 + 6 * 16 + 7 * 256] = 35;
  data[(5 + 6 * 16 + 7 * 256) >> 1] = 14 << 4;
  const file = regionFile([{ x: 1, z: 2, nbt: chunkNbt(1, 2, [{ y: 3, blocks, data }]) }]);
  const nearby = new NearbyBlocks(new Map([['0,0', file]]), 2048);
  assert.equal(nearby.ready(20, 40), false);
  await nearby.load(20, 40, 1);
  assert.equal(nearby.ready(20, 40), true);
  assert.equal(nearby.stateAt(16 + 5, 48 + 7, 32 + 6), 35 * 16 + 14);
  assert.equal(nearby.stateAt(16 + 6, 48 + 7, 32 + 6), 0);
  assert.equal(nearby.stateAt(-1, 100, 5) >> 4, 7);
});
