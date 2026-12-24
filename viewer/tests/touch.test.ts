import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Camera } from '../src/camera.ts';
import type { Vec3 } from '../src/camera.ts';
import { TouchControls } from '../src/touch.ts';

const ground = () => 30;

function setUp(view: Camera['view']) {
  const camera = new Camera();
  Object.assign(camera, { view, width: 800, height: 1600, zoom: 2, target: [1000, 30, 1000], position: [1000, 230, 1300], yaw: 0, pitch: 0.7 });
  return { camera, touch: new TouchControls(camera, ground) };
}

/** Screen position in pixels from the centre, y down. */
function project(camera: Camera, p: Vec3): [number, number] {
  const m = camera.matrix(0.1);
  const [x, y, , w] = [0, 1, 2, 3].map((r) => m[r]! * p[0] + m[4 + r]! * p[1] + m[8 + r]! * p[2] + m[12 + r]!) as [number, number, number, number];
  return [x / w * camera.width / 2, -y / w * camera.height / 2];
}

const near = (a: readonly number[], b: readonly number[], tolerance: number) =>
  assert.ok(a.every((v, i) => Math.abs(v - b[i]!) < tolerance), `${a} is not ${b}`);

/** Moves fingers from and to places in ten steps, one after the other as browsers report them, then rests and lifts them. */
function swipe(touch: TouchControls, fingers: [number, number, number, number][], rest = 200): void {
  fingers.forEach(([x, y], id) => touch.down(id, x, y, 0));
  for (let i = 1; i <= 10; i++) fingers.forEach(([x, y, tx, ty], id) => touch.move(id, x + (tx - x) * i / 10, y + (ty - y) * i / 10, i * 16));
  fingers.forEach((_, id) => touch.up(id, 160 + rest));
}

/** What the place under a finger is, so that a test can see where it goes. */
const under = (camera: Camera, x: number, y: number) => camera.lookingAt(ground, x, y)!;

test('one finger takes the city along', () => {
  for (const view of ['isometric', 'top'] as const) {
    const { camera, touch } = setUp(view);
    swipe(touch, [[0, 0, 60, -80]]);
    near(project(camera, [1000, 30, 1000]), [60, -80], 0.01);
  }
  const { camera, touch } = setUp('3d');
  const place = under(camera, 50, 100);
  swipe(touch, [[50, 100, 110, 160]]);
  near(project(camera, place), [110, 160], 12);
  assert.equal(camera.position[1], 230);
});

test('a quick swipe glides on and comes to rest, a slow one stops at once', () => {
  const { camera, touch } = setUp('top');
  swipe(touch, [[0, 0, 200, 0]], 200);
  assert.equal(touch.update(0.016), false);
  swipe(touch, [[0, 0, 200, 0]], 5);
  const before = camera.target[0];
  let frames = 0;
  while (touch.update(0.016)) assert.ok(++frames < 300);
  assert.ok(frames > 20 && camera.target[0] < before - 50);
});

test('swiping never loses the city', () => {
  for (const view of ['top', '3d'] as const) {
    const { camera, touch } = setUp(view);
    for (let i = 0; i < 100; i++) swipe(touch, [[-300, -300, 300, 700]]);
    const [x, , z] = view === 'top' ? camera.target : camera.position;
    assert.ok(x >= -1500 && z >= -1500 && x <= 3548 && z <= 3548);
  }
});

test('pinching zooms at the fingers', () => {
  const flat = setUp('top');
  swipe(flat.touch, [[50, 100, 0, 100], [150, 100, 200, 100]]);
  assert.ok(Math.abs(flat.camera.zoom - 4) < 0.01);
  near(project(flat.camera, [1050, 30, 1050]), [100, 100], 0.1);

  const { camera, touch } = setUp('3d');
  const place = under(camera, 100, 100);
  const distance = () => Math.hypot(...[0, 1, 2].map((i) => camera.position[i]! - place[i]!));
  const before = distance();
  swipe(touch, [[50, 100, -50, 100], [150, 100, 250, 100]]);
  assert.ok(distance() < before * 0.55);
  near(project(camera, place), [100, 100], 5);
  assert.equal(camera.yaw, 0);
});

test('a twist turns the isometric view by quarters, the 3D view freely, and never the top-down view', () => {
  const clockwise: [number, number, number, number][] = [[-150, 0, 0, -150], [150, 0, 0, 150]];
  const isometric = setUp('isometric');
  swipe(isometric.touch, clockwise);
  assert.equal(isometric.camera.turn, 3);
  swipe(isometric.touch, clockwise.map(([x, y, tx, ty]) => [x, y, -tx, -ty]));
  assert.equal(isometric.camera.turn, 0);

  const { camera, touch } = setUp('3d');
  const place = under(camera, 0, 0);
  swipe(touch, clockwise);
  assert.ok(camera.yaw < -0.9 && camera.yaw > -Math.PI / 2, `${camera.yaw}`);
  near(project(camera, place), [0, 0], 5);

  const top = setUp('top');
  swipe(top.touch, clockwise);
  const [[x, y], [northX, northY]] = [project(top.camera, [1000, 30, 1000]), project(top.camera, [1000, 30, 990])];
  assert.ok(Math.abs(northX - x) < 0.01 && northY < y);
});

test('two fingers up or down tilt the 3D view around what they are on', () => {
  const { camera, touch } = setUp('3d');
  const place = under(camera, 0, 0);
  swipe(touch, [[-100, 0, -100, -80], [100, 0, 100, -80]]);
  assert.ok(camera.pitch < 0.5); // up: flatter, as in map apps
  near(project(camera, place), [0, 0], 0.5);
  assert.equal(camera.yaw, 0);
  for (let i = 0; i < 30; i++) swipe(touch, [[-100, 0, -100, 300], [100, 0, 100, 300]]);
  assert.ok(camera.pitch >= 0.1 && camera.pitch <= 1.55);
});

test('a double tap comes closer, a single one or two far apart do nothing', () => {
  const { camera, touch } = setUp('top');
  const tap = (x: number, y: number, time: number) => { touch.down(1, x, y, time); touch.up(1, time + 60); };
  tap(100, 50, 0);
  tap(-200, 50, 200);
  assert.equal(touch.update(0.016), false);
  tap(100, 50, 2000);
  tap(102, 50, 2200);
  while (touch.update(0.016));
  assert.ok(Math.abs(camera.zoom - 4) < 0.01);
});
