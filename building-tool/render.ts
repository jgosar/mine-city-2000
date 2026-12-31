// Draws a building the way SimCity 2000 does: one block is one pixel wide and high, and two pixels to the side are one pixel down.
// It only uses plain arithmetic, so the pictures are the same on every computer.
import { Kind, farFaces, kind, models } from '../viewer/src/blocks.ts';
import { against, fenceArms, paneBoxes, slabBox, stairBoxes } from '../viewer/src/shapes.ts';
import { mipmaps, plainLayers } from '../viewer/src/textures.ts';
import { HEIGHT } from './model.ts';
import type { Model } from './model.ts';
import { picture } from './png.ts';
import type { Picture } from './png.ts';

/** x0, y0, z0, x1, y1, z1 in sixteenths of a block. */
type Box = readonly number[];

/** The front is the side that SimCity shows; the back is the same building turned by 180 degrees. */
export type View = 'front' | 'back';

const CUBE: Box = [0, 0, 0, 16, 16, 16];
// Sides are numbered like in the viewer: 0 down, 1 up, 2 north (z-), 3 south (z+), 4 west (x-), 5 east (x+).
const TOP = 1;
const BRIGHTNESS = [0.5, 1, 0.8, 0.8, 0.62, 0.62];

/** One colour per texture layer: its smallest mipmap. */
const colours = mipmaps(plainLayers()).at(-1)!;

const opposite = (side: number) => side ^ 1;

/** The boxes a block consists of. Thin things are drawn thicker than they are, or they would fall between the pixels. */
function boxesOf(state: number, at: (side: number) => number): readonly Box[] {
  const model = models[state];
  if (!model) return [CUBE];
  const data = state & 15;
  switch (model.shape) {
    case 'slab': return [slabBox(data)];
    case 'stairs': return stairBoxes(data);
    case 'pane': return paneBoxes(state, at).boxes;
    case 'fence': return [
      [6, 0, 6, 10, 16, 10],
      ...fenceArms(state, at).map((s) => [[7, 6, 0, 9, 15, 6], [7, 6, 10, 9, 15, 16], [0, 6, 7, 6, 15, 9], [10, 6, 7, 16, 15, 9]][s - 2]!),
    ];
    case 'gate': return [data & 1 ? [6, 5, 0, 10, 16, 16] : [0, 5, 6, 16, 16, 10]];
    case 'door': {
      // The upper half does not know its direction; the lower one does.
      const below = at(0);
      const lower = data & 8 ? (below >> 4 === state >> 4 ? below & 15 : 0) : data;
      const closed = [4, 2, 5, 3][lower & 3]!;
      return [against(lower & 4 ? [2, 5, 3, 4][lower & 3]! : closed, 3)];
    }
    case 'trapdoor': return [data & 4 ? against([3, 2, 5, 4][data & 3]!, 3) : against(data & 8 ? 1 : 0, 3)];
    case 'ladder':
    case 'wallSign': return [against(opposite(data >= 2 && data <= 5 ? data : 2), 2)];
    case 'vine': return data === 0 ? [against(1, 2)] : ([[1, 3], [2, 4], [4, 2], [8, 5]] as const).filter(([bit]) => data & bit).map(([, s]) => against(s, 2));
    case 'bed': return [[0, 0, 0, 16, 9, 16]];
    case 'chest': return [[1, 0, 1, 15, 14, 15]];
    case 'cactus': return [[1, 0, 1, 15, 16, 15]];
    case 'torch': return [[6, 0, 6, 10, 10, 10]];
    case 'cross': return [[3, 0, 3, 13, 12, 13]];
    case 'crop': return [[1, 0, 1, 15, 12, 15]];
    case 'rail':
    case 'flat': return [[0, 0, 0, 16, 1, 16]];
    case 'sign': return [[2, 7, 6, 14, 16, 10], [7, 0, 7, 9, 7, 9]];
    case 'lever': return [[5, 0, 5, 11, 6, 11]];
    case 'button': {
      const b = against([4, 4, 5, 2, 3][data & 7] ?? 4, 2, 5);
      return [[b[0]!, 6, b[2]!, b[3]!, 10, b[5]!]];
    }
    case 'box': return [model.box!];
  }
}

/** The lowest and highest layers that hold anything, or null for an empty model. */
function extent({ width, blocks }: Model): { bottom: number; top: number } | null {
  const layer = width * width;
  const used = (y: number) => blocks.subarray(y * layer, (y + 1) * layer).some((state) => kind[state] !== Kind.Air);
  let bottom = 0;
  while (bottom < HEIGHT && !used(bottom)) bottom++;
  if (bottom === HEIGHT) return null;
  let top = HEIGHT - 1;
  while (!used(top)) top--;
  return { bottom, top: top + 1 };
}

/** scale: pixels per block. The picture is as high as the building needs. */
export function render(model: Model, { view = 'front', scale = 1 }: { view?: View; scale?: number } = {}): Picture {
  const { width, blocks } = model;
  const range = extent(model);
  if (!range) return picture(2 * width * scale, width * scale);
  const { bottom, top } = range;
  const layer = width * width;
  const turned = view === 'back';

  // Position within blocks[]; the back view reads the model from the opposite corner.
  const index = (x: number, y: number, z: number) => (turned ? width - 1 - x + (width - 1 - z) * width : x + z * width) + y * layer;
  const inside = (x: number, y: number, z: number) => x >= 0 && z >= 0 && y >= 0 && x < width && z < width && y < HEIGHT;
  const shapes = new Map<number, readonly Box[]>();
  const boxesAt = (x: number, y: number, z: number, state: number): readonly Box[] => {
    if (kind[state] !== Kind.Model) return [CUBE];
    const i = index(x, y, z);
    let boxes = shapes.get(i);
    if (!boxes) {
      const [mx, mz] = [i % width, Math.floor(i % layer / width)];
      boxes = boxesOf(state, (side) => {
        const [nx, ny, nz] = [mx + (side === 5 ? 1 : side === 4 ? -1 : 0), y + (side === 1 ? 1 : side === 0 ? -1 : 0), mz + (side === 3 ? 1 : side === 2 ? -1 : 0)];
        return inside(nx, ny, nz) ? blocks[nx + nz * width + ny * layer]! : 0;
      });
      if (turned) boxes = boxes.map((b) => [16 - b[3]!, b[1]!, 16 - b[5]!, 16 - b[0]!, b[4]!, 16 - b[2]!]);
      shapes.set(i, boxes);
    }
    return boxes;
  };

  const result = picture(2 * width * scale, (top - bottom + width) * scale);
  for (let row = 0; row < result.height; row++) {
    for (let column = 0; column < result.width; column++) {
      // The line of sight through the middle of the pixel runs from the front corner to the back one: every block it moves
      // back in x, it also moves back in z and down. It starts at the height of the roof, or where it enters the area.
      const across = (column + 0.5) / scale - width; // x - z
      const down = (row + 0.5) / scale; // (x + z) / 2 at roof height
      const startX = down + across / 2;
      const startZ = down - across / 2;
      let t = Math.max(0, startX - width, startZ - width);
      let x = Math.ceil(startX - t) - 1;
      let y = Math.ceil(top - t) - 1;
      let z = Math.ceil(startZ - t) - 1;
      search: while (x >= 0 && z >= 0 && y >= bottom) {
        const state = blocks[index(x, y, z)]!;
        if (kind[state] !== Kind.Air) {
          let hit = Infinity;
          let side = TOP;
          for (const b of boxesAt(x, y, z, state)) {
            const enterX = startX - x - b[3]! / 16;
            const enterY = top - y - b[4]! / 16;
            const enterZ = startZ - z - b[5]! / 16;
            const enter = Math.max(enterX, enterY, enterZ);
            const leave = Math.min(startX - x - b[0]! / 16, top - y - b[1]! / 16, startZ - z - b[2]! / 16);
            if (enter >= leave || enter >= hit) continue;
            hit = enter;
            side = enter === enterY ? TOP : enter === enterZ ? 3 : 5;
          }
          if (hit < Infinity) {
            const colour = farFaces[state * 6 + (turned && side !== TOP ? opposite(side) : side)]! * 4;
            const light = BRIGHTNESS[side]!;
            for (let c = 0; c < 3; c++) result.data[(row * result.width + column) * 4 + c] = Math.round(colours[colour + c]! * light);
            result.data[(row * result.width + column) * 4 + 3] = 255;
            break search;
          }
        }
        // On to the block behind the nearest of the three faces the line can leave through.
        t = Math.min(startX - x, top - y, startZ - z);
        if (t === top - y) y--;
        else if (t === startX - x) x--;
        else z--;
      }
    }
  }
  return result;
}
