// The blocks that are not full cubes, built from boxes measured in sixteenths of a block.
import { Kind, Layer, kind } from './blocks.ts';
import type { Model } from './blocks.ts';
import type { Words } from './mesher.ts';

// Bits of a model quad (four words); the vertex shader in renderer.ts unpacks them.
const ROTATE = 10;
const MIRROR = 1 << 12;
/** Pseudo sides for the two diagonals of plants. */
const DIAGONAL = 6;

const SIDE_X = [0, 0, 0, 0, -1, 1];
const SIDE_Z = [0, 0, -1, 1, 0, 0];

let sink: Words;
let origin0 = 0;

/** lean: 0 upright, else the side of the wall (2..5) that a torch is fixed to. */
function quad(side: number, x: number, y: number, z: number, w: number, h: number, layer: number, look = 0, lean = 0): void {
  sink.push(origin0, side | (lean << 3) | (x << 6) | (y << 11) | (z << 16) | (w << 21) | (h << 26));
  sink.push(layer | look, 0);
}

/** hide: bit per side that needs no face. */
function box(b: readonly number[], tiles: readonly number[], hide = 0, look: readonly number[] = [0, 0, 0, 0, 0, 0], lean = 0): void {
  const [x0, y0, z0, x1, y1, z1] = b as [number, number, number, number, number, number];
  const face = (side: number, x: number, y: number, z: number, w: number, h: number) => {
    if ((hide >> side) & 1 || w === 0 || h === 0) return;
    quad(side, x, y, z, w, h, tiles[side]!, look[side], lean);
  };
  face(0, x0, y0, z0, x1 - x0, z1 - z0);
  face(1, x0, y1, z0, x1 - x0, z1 - z0);
  face(2, x0, y0, z0, x1 - x0, y1 - y0);
  face(3, x0, y0, z1, x1 - x0, y1 - y0);
  face(4, x0, y0, z0, z1 - z0, y1 - y0);
  face(5, x1, y0, z0, z1 - z0, y1 - y0);
}

/** A box covering the given range of a block along the direction of a side, e.g. a door 3 thick at the west. */
export function against(side: number, thickness: number, inset = 0): number[] {
  const lo = inset;
  const hi = 16 - inset;
  switch (side) {
    case 0: return [lo, 0, lo, hi, thickness, hi];
    case 1: return [lo, 16 - thickness, lo, hi, 16, hi];
    case 2: return [lo, 0, 0, hi, 16, thickness];
    case 3: return [lo, 0, 16 - thickness, hi, 16, 16];
    case 4: return [0, 0, lo, thickness, 16, hi];
    default: return [16 - thickness, 0, lo, 16, 16, hi];
  }
}

export const slabBox = (data: number): number[] => (data & 8 ? [0, 8, 0, 16, 16, 16] : [0, 0, 0, 16, 8, 16]);

/** The lower half (upper when upside down), plus half a step on the high side: 0 east, 1 west, 2 south, 3 north. */
export function stairBoxes(data: number): [number[], number[]] {
  const flip = data & 4 ? 8 : 0;
  const step = against([5, 4, 3, 2][data & 3]!, 8);
  step[1] = 8 - flip;
  step[4] = 16 - flip;
  return [[0, flip, 0, 16, flip + 8, 16], step];
}

/** One or two crossing boxes, and which sides (2..5) the pane is joined at. */
export function paneBoxes(state: number, at: (side: number) => number): { boxes: number[][]; joined: number[] } {
  const joined = [2, 3, 4, 5].filter((s) => {
    const n = at(s);
    return kind[n] === Kind.Solid || n >> 4 === 20 || n >> 4 === state >> 4;
  });
  const reaches = (s: number) => joined.length === 0 || joined.includes(s);
  const [x0, x1] = [reaches(4) ? 0 : 7, reaches(5) ? 16 : 9];
  const [z0, z1] = [reaches(2) ? 0 : 7, reaches(3) ? 16 : 9];
  const boxes: number[][] = [];
  if (x1 - x0 > 2) boxes.push([x0, 0, 7, x1, 16, 9]);
  if (z1 - z0 > 2) boxes.push([7, 0, z0, 9, 16, z1]);
  return { boxes, joined };
}

/** The sides (2..5) towards which a fence has rails. */
export const fenceArms = (state: number, at: (side: number) => number): number[] => [2, 3, 4, 5].filter((s) => {
  const n = at(s);
  return kind[n] === Kind.Solid || n >> 4 === state >> 4 || n >> 4 === 107;
});

/** Mirrors a side's texture so that its right edge points towards the given side of the block. */
function rightTowards(side: number, towards: number): number {
  // Seen from outside, the right edge of north is west, of south east, of west south, of east north.
  const right = [5, 5, 4, 5, 3, 2][side]!;
  return right === towards ? 0 : MIRROR;
}

const opposite = (side: number) => side ^ 1;

/** Emits the faces of the block at index i of the grid; (x, y, z) is its position within the tile. */
export function emitModel(
  out: Words, model: Model, state: number, cells: Uint16Array, i: number, size: number, x: number, y: number, z: number,
): void {
  sink = out;
  origin0 = x | (y << 6) | (z << 14);
  const layer = size * size;
  const data = state & 15;
  const { tiles } = model;
  const at = (side: number) => {
    const n = i + (side === 0 ? -layer : side === 1 ? layer : SIDE_X[side]! + SIDE_Z[side]! * size);
    return n < 0 || n >= cells.length ? 0 : cells[n]!;
  };
  const opaque = (side: number) => kind[at(side)] === Kind.Solid;
  /** Hides the faces of a box that lie flush against an opaque neighbour. */
  const flush = (b: readonly number[]) => {
    const touches = [b[1] === 0, b[4] === 16, b[2] === 0, b[5] === 16, b[0] === 0, b[3] === 16];
    let hide = 0;
    for (let s = 0; s < 6; s++) if (touches[s] && opaque(s)) hide |= 1 << s;
    return hide;
  };
  const solidBox = (b: readonly number[], extra = 0) => box(b, tiles, flush(b) | extra);

  switch (model.shape) {
    case 'slab':
      solidBox(slabBox(data));
      break;
    case 'stairs': {
      const [half, step] = stairBoxes(data);
      solidBox(half);
      solidBox(step, data & 4 ? 1 << 1 : 1 << 0);
      break;
    }
    case 'pane': {
      const { boxes, joined } = paneBoxes(state, at);
      let ends = 0; // no edges where the pane continues, nor above and below another pane
      for (const s of joined) ends |= 1 << s;
      if (at(0) >> 4 === state >> 4 || opaque(0)) ends |= 1;
      if (at(1) >> 4 === state >> 4 || opaque(1)) ends |= 2;
      for (const b of boxes) box(b, tiles, ends);
      break;
    }
    case 'fence': {
      box([6, 0, 6, 10, 16, 10], tiles, (opaque(0) || at(0) >> 4 === state >> 4 ? 1 : 0) | (at(1) >> 4 === state >> 4 ? 2 : 0));
      for (const s of fenceArms(state, at)) {
        const inner = (1 << s) | (1 << opposite(s));
        for (const [y0, y1] of [[6, 9], [12, 15]] as const) {
          const b = s === 2 ? [7, y0, 0, 9, y1, 6] : s === 3 ? [7, y0, 10, 9, y1, 16] : s === 4 ? [0, y0, 7, 6, y1, 9] : [10, y0, 7, 16, y1, 9];
          box(b, tiles, inner);
        }
      }
      break;
    }
    case 'gate':
      box(data & 1 ? [7, 5, 0, 9, 16, 16] : [0, 5, 7, 16, 16, 9], tiles);
      break;
    case 'torch': {
      // 1..4: fixed to the wall at the west, east, north, south; otherwise standing.
      const wall = [0, 4, 5, 2, 3][data] ?? 0;
      // The top of the flame is the 2 x 2 pixels under the tip, not whatever is at the middle of the texture.
      box([7, 0, 7, 9, 10, 9], tiles, wall ? 0 : 1, [0, 0, 0, 0, 0, 0], wall);
      break;
    }
    case 'door': {
      // Each half stores only part of the state: the lower one direction and open, the upper one the hinge.
      const upper = (data & 8) !== 0;
      const other = at(upper ? 0 : 1);
      const paired = other >> 4 === state >> 4;
      const lower = upper ? (paired ? other & 15 : 0) : data;
      const hingeFlag = upper ? data & 1 : paired ? other & 1 : 0;
      const direction = lower & 3;
      const closed = [4, 2, 5, 3][direction]!;
      const turnedSide = [[2, 3], [5, 4], [3, 2], [4, 5]][direction]![hingeFlag]!;
      const open = (lower & 4) !== 0;
      const position = open ? turnedSide : closed;
      const knob = opposite(open ? closed : turnedSide);
      const b = against(position, 3);
      const look = [0, 0, 0, 0, 0, 0];
      look[position] = rightTowards(position, knob);
      look[opposite(position)] = rightTowards(opposite(position), knob);
      box(b, tiles, flush(b) | (paired ? (upper ? 1 : 2) : 0), look);
      break;
    }
    case 'trapdoor':
      box(data & 4 ? against([3, 2, 5, 4][data & 3]!, 3) : data & 8 ? against(1, 3) : against(0, 3), tiles);
      break;
    case 'ladder':
    case 'wallSign': {
      const back = opposite(data >= 2 && data <= 5 ? data : 2);
      if (model.shape === 'wallSign') {
        const b = against(back, 2);
        b[1] = 5;
        b[4] = 12;
        box(b, tiles, flush(b));
      } else {
        const b = against(back, 1);
        box(b, tiles, 0x3f & ~(1 << opposite(back)));
      }
      break;
    }
    case 'rail': {
      const plain = state >> 4 === 66;
      const shape = plain ? data : data & 7;
      const turn = plain && shape >= 6 ? shape - 6 : shape === 1 || shape === 2 || shape === 3 ? 1 : 0;
      quad(1, 0, 1, 0, 16, 16, tiles[1]!, turn << ROTATE);
      break;
    }
    case 'flat':
      quad(1, 0, 1, 0, 16, 16, tiles[1]!);
      break;
    case 'bed': {
      // The head lies towards the south, west, north, east for 0..3; the texture's right edge is the head end.
      const direction = data & 3;
      const headSide = [3, 4, 2, 5][direction]!;
      const isHead = (data & 8) !== 0;
      const t = [...tiles];
      const look = [0, 0, 0, 0, 0, 0];
      look[1] = [1, 2, 3, 0][direction]! << ROTATE;
      for (const s of [2, 3, 4, 5]) look[s] = rightTowards(s, headSide);
      t[headSide] = 152;
      t[opposite(headSide)] = 149;
      const joint = isHead ? opposite(headSide) : headSide;
      box([0, 0, 0, 16, 9, 16], t, 1 | (1 << joint), look);
      break;
    }
    case 'chest': {
      let front = data >= 2 && data <= 5 ? data : 3;
      const t = [...tiles];
      const look = [0, 0, 0, 0, 0, 0];
      const b = [1, 0, 1, 15, 14, 15];
      let hide = 0;
      const partner = [2, 3, 4, 5].find((s) => at(s) >> 4 === state >> 4);
      if (partner === undefined) {
        t[front] = Layer.chestFront;
      } else {
        if (partner >> 1 === front >> 1) front = partner >> 1 === 1 ? 5 : 3; // a pair can only face across its length
        b[[1, 4, 2, 5, 0, 3][partner]!] = partner & 1 ? 16 : 0;
        hide = 1 << partner;
        // The front texture has two halves; which one this is depends on where the partner is, seen from the front.
        const partnerRight = rightTowards(front, partner) === 0;
        t[front] = partnerRight ? Layer.largeFrontA : Layer.largeFrontB;
        t[opposite(front)] = partnerRight ? Layer.largeBackB : Layer.largeBackA;
        t[1] = partnerRight ? Layer.largeTopA : Layer.largeTopB;
        look[1] = [0, 0, 2, 0, 1, 3][front]! << ROTATE;
      }
      box(b, t, hide | (opaque(0) ? 1 : 0), look);
      break;
    }
    case 'cactus': {
      // The sides are inset by a pixel but drawn over the full width, so that the spines stick out.
      quad(2, 0, 0, 1, 16, 16, tiles[2]!);
      quad(3, 0, 0, 15, 16, 16, tiles[3]!);
      quad(4, 1, 0, 0, 16, 16, tiles[4]!);
      quad(5, 15, 0, 0, 16, 16, tiles[5]!);
      quad(1, 0, 16, 0, 16, 16, tiles[1]!);
      break;
    }
    case 'cross':
      quad(DIAGONAL, 0, 0, 0, 16, 16, tiles[2]!);
      quad(DIAGONAL + 1, 0, 0, 0, 16, 16, tiles[2]!);
      break;
    case 'crop':
      for (const p of [4, 12]) {
        quad(3, 0, 0, p, 16, 16, tiles[2]!);
        quad(5, p, 0, 0, 16, 16, tiles[2]!);
      }
      break;
    case 'vine':
      for (const [bit, s] of [[1, 3], [2, 4], [4, 2], [8, 5]] as const) {
        if (data & bit) box(against(s, 1), tiles, 0x3f & ~(1 << opposite(s)));
      }
      if (data === 0 || opaque(1)) quad(1, 0, 15, 0, 16, 16, tiles[1]!);
      break;
    case 'sign':
      box([7, 0, 7, 9, 9, 9], tiles, 1);
      box((data + 2) & 4 ? [7, 9, 0, 9, 16, 16] : [0, 9, 7, 16, 16, 9], tiles);
      break;
    case 'lever':
      box([5, 0, 5, 11, 3, 11], tiles);
      box([7, 0, 7, 9, 10, 9], [96, 96, 96, 96, 96, 96], 1);
      break;
    case 'button': {
      const b = against([4, 4, 5, 2, 3][data & 7] ?? 4, 2, 5);
      b[1] = 6;
      b[4] = 10;
      box(b, tiles);
      break;
    }
    case 'box':
      solidBox(model.box!);
      break;
  }
}
