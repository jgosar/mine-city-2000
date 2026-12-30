// Prepares the picture that a building is designed from: SimCity's sprite, the sprite straightened so that its front, right
// side and top can be measured, and empty frames for drawing the three clean views. One pixel is one block everywhere.
import { draw, picture, rectangle } from './png.ts';
import type { Picture, Rgb } from './png.ts';

const MARGIN = 6;
const PAPER: Rgb = [255, 255, 255];
const FRAME: Rgb = [0, 0, 0];
/** SCURK shows buildings on this colour. */
const BACKDROP: Rgb = [0, 0, 255];

/** Moves every pixel to the place that shift gives for it, and crops nothing. */
function move(source: Picture, shift: (x: number, y: number) => readonly [number, number]): Picture {
  let [left, top, right, bottom] = [Infinity, Infinity, -Infinity, -Infinity];
  // Skews are straight, so the corners are the outermost points.
  for (const x of [0, source.width - 1]) {
    for (const y of [0, source.height - 1]) {
      const [tx, ty] = shift(x, y);
      left = Math.min(left, tx);
      right = Math.max(right, tx);
      top = Math.min(top, ty);
      bottom = Math.max(bottom, ty);
    }
  }
  const result = picture(right - left + 1, bottom - top + 1);
  for (let y = 0; y < source.height; y++) {
    for (let x = 0; x < source.width; x++) {
      const [tx, ty] = shift(x, y);
      const from = (y * source.width + x) * 4;
      result.data.set(source.data.subarray(from, from + 4), ((ty - top) * result.width + tx - left) * 4);
    }
  }
  return result;
}

// Sprites are symmetric around the line between their two middle columns, and their edges climb one pixel every two columns,
// starting with a step of a single column on each side of that line: hence the exact 1:2 skews below. (MS Paint only skews by
// whole degrees; 27 is the closest it gets to the real angle of 26.57.)

/** Makes the left visible wall, the front, face the viewer. */
export const frontView = (sprite: Picture): Picture => {
  const middle = sprite.width / 2;
  return move(sprite, (x, y) => [x, y + Math.floor((middle - x) / 2)]);
};

/** Makes the right visible wall face the viewer. */
export const rightView = (sprite: Picture): Picture => {
  const middle = sprite.width / 2;
  return move(sprite, (x, y) => [x, y + Math.floor((x - middle + 1) / 2)]);
};

/** Turns the roofs, which lean to the right in the front view, into a plan: a skew of exactly 1:1 (45 degrees). */
export const topView = (sprite: Picture): Picture => move(frontView(sprite), (x, y) => [x + y, y]);

/** An empty frame around width x height pixels. */
function frame(target: Picture, left: number, top: number, width: number, height: number): void {
  rectangle(target, left, top, width + 2, height + 2, FRAME);
  rectangle(target, left + 1, top + 1, width, height, BACKDROP);
}

export function createSketch(sprite: Picture): Picture {
  const original = picture(sprite.width, sprite.height, BACKDROP);
  draw(original, sprite, 0, 0);
  const right = rightView(original);
  const front = frontView(original);
  const top = topView(original);

  const side = sprite.width / 2; // width of a wall in blocks
  // Enough for every wall and roof that is not in front of the building's middle; the floor is one of the rows.
  const wallHeight = sprite.height - side / 2;

  const column = Math.max(original.width, right.width, 2 * side + 6) + MARGIN;
  const secondRow = MARGIN + Math.max(original.height, front.height) + MARGIN;
  const frames = secondRow + Math.max(right.height, top.height) + MARGIN;
  const width = MARGIN + column + Math.max(front.width, top.width) + MARGIN;
  const sketch = picture(width, frames + side + 2 + 2 + wallHeight + 2 + MARGIN, PAPER);

  draw(sketch, original, MARGIN, MARGIN);
  draw(sketch, front, MARGIN + column, MARGIN);
  draw(sketch, right, MARGIN, secondRow);
  draw(sketch, top, MARGIN + column, secondRow);
  // The plan, and below it the front and the right side: edges that touch in the building are next to each other.
  frame(sketch, MARGIN, frames, side, side);
  frame(sketch, MARGIN, frames + side + 4, side, wallHeight);
  frame(sketch, MARGIN + side + 4, frames + side + 4, side, wallHeight);
  return sketch;
}
