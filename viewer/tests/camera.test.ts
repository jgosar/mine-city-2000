import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Camera } from '../src/camera.ts';
import type { Vec3 } from '../src/camera.ts';

/** Screen position in pixels from the centre, y down. */
function project(camera: Camera, p: Vec3): [number, number] {
  const m = camera.matrix(0.1);
  const [x, y, , w] = [0, 1, 2, 3].map((r) => m[r]! * p[0] + m[4 + r]! * p[1] + m[8 + r]! * p[2] + m[12 + r]!) as [number, number, number, number];
  return [x / w * camera.width / 2, -y / w * camera.height / 2];
}

function camera(view: Camera['view']): Camera {
  const c = new Camera();
  Object.assign(c, { view, width: 1600, height: 900, zoom: 2, target: [500, 30, 600] });
  return c;
}

const near = (a: readonly number[], b: readonly number[], tolerance = 0.01) =>
  assert.ok(a.every((v, i) => Math.abs(v - b[i]!) < tolerance), `${a} is not ${b}`);

test('top-down: north is up and a block has the size of the zoom', () => {
  near(project(camera('top'), [510, 30, 600]), [20, 0]);
  near(project(camera('top'), [500, 30, 590]), [0, -20]);
});

test('isometric: a tile and a building have the size of their picture in SimCity', () => {
  const c = camera('isometric');
  c.zoom = Math.SQRT2; // SimCity's own size
  const [x, y] = project(c, [516, 30, 600]);
  near([x, y], [16, 8]); // one side of a 32 x 16 pixel tile
  near(project(c, [500, 30 + 100, 600]), [0, -100]); // 100 pixels high there, 100 blocks here
});

for (const view of ['top', 'isometric'] as const) {
  test(`${view}: panning follows the mouse and zooming keeps the point under it`, () => {
    const c = camera(view);
    const p: Vec3 = [540, 30, 620];
    const [x, y] = project(c, p);
    c.pan(30, -12);
    near(project(c, p), [x + 30, y - 12]);
    const [px, py] = project(c, p);
    c.zoomAt(1.5, px, py);
    near(project(c, p), [px, py]);
  });
}

test('switching views keeps the place in the middle of the screen', () => {
  const ground = () => 30;
  const c = camera('isometric');
  for (const view of ['3d', 'top', '3d', 'isometric', 'top'] as const) {
    c.switchTo(view, ground);
    near(project(c, [500, 30, 600]), [0, 0], 8);
  }
});
