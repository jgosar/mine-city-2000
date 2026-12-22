// What every block looks like. A block "state" is id * 16 + data (0..4095), exactly what the region files store.
// Texture "layers" 0..255 are the tiles of Minecraft 1.3.2's terrain.png; the ones from 256 are composed by textures.ts.
// Sides are numbered like Minecraft does: 0 down, 1 up, 2 north (z-), 3 south (z+), 4 west (x-), 5 east (x+).

export const Layer = {
  grassTop: 256, grassSide: 257,
  leaves: 258, // +0 oak, +1 spruce, +2 birch, +3 jungle, see-through
  solidLeaves: 262, // same order, without holes (used from a distance)
  tallGrass: 266, fern: 267, vine: 268, water: 269, farGlass: 270,
  chestTop: 271, chestFront: 272, chestSide: 273,
  largeTopA: 274, largeTopB: 275, largeFrontA: 276, largeFrontB: 277, largeBackA: 278, largeBackB: 279,
  lilyPad: 280, redstone: 281,
  count: 282,
} as const;

/** How a block is drawn. Order matters: everything from Glass up lets you see what is behind it. */
export const Kind = { Air: 0, Solid: 1, Cutout: 2, Translucent: 3, Model: 4 } as const;

export type Shape =
  | 'slab' | 'stairs' | 'pane' | 'fence' | 'gate' | 'torch' | 'door' | 'trapdoor' | 'ladder' | 'rail' | 'bed' | 'chest'
  | 'cactus' | 'cross' | 'crop' | 'vine' | 'flat' | 'box' | 'sign' | 'wallSign' | 'lever' | 'button';

export interface Model {
  shape: Shape;
  /** Layer per side. */
  tiles: readonly number[];
  /** For shape "box": x0, y0, z0, x1, y1, z1 in sixteenths of a block. */
  box?: readonly number[];
}

const STATES = 4096;
export const kind = new Uint8Array(STATES);
/** Layer for state * 6 + side. */
export const faces = new Uint16Array(STATES * 6);
/** Same as faces, for the simplified versions seen from a distance. */
export const farFaces = new Uint16Array(STATES * 6);
/** 1 when the block still appears in the simplified versions. */
export const farSolid = new Uint8Array(STATES);
/** 1 when the block separates inside from outside. Blocks with holes, such as fences, do not. */
export const blocksAir = new Uint8Array(STATES);
/** 1 on the sides (state * 6 + side) whose texture is turned by 90 degrees: logs lying down. */
export const turned = new Uint8Array(STATES * 6);
export const models: (Model | undefined)[] = [];
/** Ids that have a definition of their own here (anything else is drawn as a plain grey cube). */
export const knownIds = new Set<number>([0]);

// Pseudo states used by the mesher; id 255 does not exist in Minecraft 1.3.2 worlds.
/** Outside of the loaded area. */
export const OUTSIDE = 0xfff;
/** The hollow space under the terrain: never drawn, except as a cliff at the edge of the city. */
export const VOID = 0xff0;
/** Rooms that cannot be seen from outside; filled in for the simplified versions. */
export const ROOM = 0xff1;

type Tiles = number | { top: number; bottom?: number; side: number } | readonly number[];

function expand(t: Tiles): number[] {
  if (typeof t === 'number') return [t, t, t, t, t, t];
  if ('side' in t) return [t.bottom ?? t.top, t.top, t.side, t.side, t.side, t.side];
  return [...t];
}

function set(state: number, k: number, tiles: number[], far: { tiles?: number[]; solid: boolean; blocks?: boolean }): void {
  kind[state] = k;
  farSolid[state] = far.solid ? 1 : 0;
  blocksAir[state] = (far.blocks ?? far.solid) ? 1 : 0;
  for (let s = 0; s < 6; s++) {
    faces[state * 6 + s] = tiles[s]!;
    farFaces[state * 6 + s] = (far.tiles ?? tiles)[s]!;
  }
}

function each(id: number, define: (data: number, state: number) => void): void {
  knownIds.add(id);
  for (let data = 0; data < 16; data++) define(data, id * 16 + data);
}

function cube(id: number, tiles: Tiles | ((data: number) => Tiles)): void {
  each(id, (data, state) => set(state, Kind.Solid, expand(typeof tiles === 'function' ? tiles(data) : tiles), { solid: true }));
}

interface ModelOptions {
  box?: readonly number[];
  /** Still visible from a distance, as a full cube. */
  solid?: boolean;
  /** Keeps outside air out although it is not visible from a distance. */
  farTiles?: Tiles;
}

function model(id: number, shape: Shape, tiles: Tiles | ((data: number) => Tiles), { box, solid = false, farTiles }: ModelOptions = {}): void {
  each(id, (data, state) => {
    const t = expand(typeof tiles === 'function' ? tiles(data) : tiles);
    set(state, Kind.Model, t, { solid, blocks: solid && shape !== 'stairs' && shape !== 'slab', tiles: farTiles === undefined ? t : expand(farTiles) });
    models[state] = { shape, tiles: t, box };
  });
}

/** Front face in the direction given by data 2..5, as furnaces and dispensers use it. */
const facing = (data: number, top: number, side: number, front: number): number[] =>
  [top, top, side, side, side, side].map((t, s) => (s === (data >= 2 && data <= 5 ? data : 3) ? front : t));

/** Pumpkins count their direction differently: 0 south, 1 west, 2 north, 3 east. */
const pumpkin = (data: number, face: number): number[] => {
  const front = [3, 4, 2, 5][data & 3];
  return [102, 102, 118, 118, 118, 118].map((t, s) => (s === front ? face : t));
};

const wool = (data: number): number => {
  if (data === 0) return 64;
  const n = ~data & 15;
  return 113 + ((n & 8) >> 3) + (n & 7) * 16;
};

const planks = [4, 198, 214, 199];
const slabTiles: readonly Tiles[] = [
  { top: 6, side: 5 }, { top: 176, bottom: 208, side: 192 }, 4, 16, 7, 54, { top: 6, side: 5 }, { top: 6, side: 5 },
];

const mushroom = (data: number, cap: number): number[] => {
  const pores = 142;
  const stem = 141;
  if (data === 10) return [pores, pores, stem, stem, stem, stem];
  if (data === 14) return [cap, cap, cap, cap, cap, cap];
  if (data === 15) return [stem, stem, stem, stem, stem, stem];
  if (data < 1 || data > 9) return [pores, pores, pores, pores, pores, pores];
  const column = (data - 1) % 3; // 0 west, 2 east
  const row = Math.floor((data - 1) / 3); // 0 north, 2 south
  return [pores, cap, row === 0 ? cap : pores, row === 2 ? cap : pores, column === 0 ? cap : pores, column === 2 ? cap : pores];
};

// Anything not defined below: a plain grey cube.
for (let state = 16; state < STATES; state++) set(state, Kind.Solid, expand(1), { solid: true });
set(OUTSIDE, Kind.Air, expand(0), { solid: false });
set(VOID, Kind.Solid, expand(192), { solid: true });
set(ROOM, Kind.Solid, expand(1), { solid: true });

cube(1, 1);
cube(2, { top: Layer.grassTop, bottom: 2, side: Layer.grassSide });
cube(3, 2);
cube(4, 16);
cube(5, (d) => planks[d & 3]!);
cube(7, 17);
cube(12, 18);
cube(13, 19);
cube(14, 32);
cube(15, 33);
cube(16, 34);
each(17, (data, state) => {
  const bark = [20, 116, 117, 153][data & 3]!;
  const axis = data >> 2; // 0 upright, 1 along x, 2 along z, 3 bark on all sides
  const ends = axis === 0 ? [0, 1] : axis === 1 ? [4, 5] : axis === 2 ? [2, 3] : [];
  set(state, Kind.Solid, [0, 1, 2, 3, 4, 5].map((s) => (ends.includes(s) ? 21 : bark)), { solid: true });
  if (axis === 1) for (const s of [0, 1, 2, 3]) turned[state * 6 + s] = 1;
  if (axis === 2) for (const s of [4, 5]) turned[state * 6 + s] = 1;
});
cube(19, 48);
cube(21, 160);
cube(22, 144);
cube(23, (d) => facing(d, 62, 45, 46));
cube(24, (d) => (d === 1 ? { top: 176, side: 229 } : d === 2 ? { top: 176, side: 230 } : { top: 176, bottom: 208, side: 192 }));
cube(25, 74);
cube(35, (d) => wool(d));
cube(41, 23);
cube(42, 22);
cube(43, (d) => slabTiles[d & 7]!);
cube(45, 7);
cube(46, { top: 9, bottom: 10, side: 8 });
cube(47, { top: 4, side: 35 });
cube(48, 36);
cube(49, 37);
cube(56, 50);
cube(57, 24);
cube(58, [4, 43, 60, 59, 60, 59]);
cube(61, (d) => facing(d, 62, 45, 44));
cube(62, (d) => facing(d, 62, 45, 61));
cube(73, 51);
cube(74, 51);
cube(80, 66);
cube(82, 72);
cube(84, { top: 75, bottom: 74, side: 74 });
cube(86, (d) => pumpkin(d, 119));
cube(87, 103);
cube(88, 104);
cube(89, 105);
cube(91, (d) => pumpkin(d, 120));
cube(97, (d) => [1, 16, 54][d] ?? 1);
cube(98, (d) => [54, 100, 101, 213][d & 3]!);
cube(99, (d) => mushroom(d, 126));
cube(100, (d) => mushroom(d, 125));
cube(103, { top: 137, side: 136 });
cube(110, { top: 78, bottom: 2, side: 77 });
cube(112, 224);
cube(121, 175);
cube(123, 211);
cube(124, 212);
cube(125, (d) => planks[d & 3]!);
cube(129, 171);
cube(133, 25);

// Cubes with holes.
each(18, (data, state) => set(state, Kind.Cutout, expand(Layer.leaves + (data & 3)), { solid: true, blocks: false, tiles: expand(Layer.solidLeaves + (data & 3)) }));
each(20, (_, state) => set(state, Kind.Cutout, expand(49), { solid: true, tiles: expand(Layer.farGlass) }));
each(52, (_, state) => set(state, Kind.Cutout, expand(65), { solid: true }));

// Liquids and ice.
for (const id of [8, 9]) each(id, (_, state) => set(state, Kind.Translucent, expand(Layer.water), { solid: true }));
each(79, (_, state) => set(state, Kind.Translucent, expand(67), { solid: true }));
for (const id of [10, 11]) cube(id, 237);

// Everything that is not a full cube.
for (const [id, tiles] of [[53, 4], [67, 16], [108, 7], [109, 54], [114, 224], [128, { top: 176, bottom: 208, side: 192 }], [134, 198], [135, 214], [136, 199]] as const) {
  model(id, 'stairs', tiles, { solid: true });
}
model(44, 'slab', (d) => slabTiles[d & 7]!, { solid: true });
model(126, 'slab', (d) => planks[d & 3]!, { solid: true });
model(102, 'pane', [148, 148, 49, 49, 49, 49], { solid: true, farTiles: Layer.farGlass });
model(101, 'pane', 85);
model(85, 'fence', 4);
model(113, 'fence', 224);
model(107, 'gate', 4);
model(50, 'torch', 80);
model(75, 'torch', 115);
model(76, 'torch', 99);
model(64, 'door', (d) => (d & 8 ? 81 : 97), { solid: true });
model(71, 'door', (d) => (d & 8 ? 82 : 98), { solid: true });
model(96, 'trapdoor', 84);
model(65, 'ladder', 83);
model(66, 'rail', (d) => (d >= 6 ? 112 : 128));
model(27, 'rail', 163);
model(28, 'rail', 195);
model(26, 'bed', (d) => (d & 8 ? [4, 135, 151, 151, 151, 151] : [4, 134, 150, 150, 150, 150]));
model(54, 'chest', [Layer.chestTop, Layer.chestTop, Layer.chestSide, Layer.chestSide, Layer.chestSide, Layer.chestSide]);
model(95, 'chest', [Layer.chestTop, Layer.chestTop, Layer.chestSide, Layer.chestSide, Layer.chestSide, Layer.chestSide]);
model(130, 'box', 37, { box: [1, 0, 1, 15, 14, 15] });
model(81, 'cactus', { top: 69, bottom: 71, side: 70 });
model(6, 'cross', (d) => [15, 63, 79, 30][d & 3]!);
model(30, 'cross', 11);
model(31, 'cross', (d) => [55, Layer.tallGrass, Layer.fern][d] ?? Layer.tallGrass);
model(32, 'cross', 55);
model(37, 'cross', 13);
model(38, 'cross', 12);
model(39, 'cross', 29);
model(40, 'cross', 28);
model(83, 'cross', 73);
model(59, 'crop', (d) => 88 + (d & 7));
model(115, 'crop', (d) => (d >= 3 ? 228 : d > 0 ? 227 : 226));
model(104, 'cross', 111);
model(105, 'cross', 111);
model(106, 'vine', Layer.vine);
model(111, 'flat', Layer.lilyPad);
model(55, 'flat', Layer.redstone);
model(51, 'cross', 31);
model(63, 'sign', 4);
model(68, 'wallSign', 4);
model(69, 'lever', 16);
model(77, 'button', 1);
model(70, 'box', 1, { box: [1, 0, 1, 15, 1, 15] });
model(72, 'box', 4, { box: [1, 0, 1, 15, 1, 15] });
model(78, 'box', 66, { box: [0, 0, 0, 16, 2, 16] });
model(60, 'box', { top: 87, bottom: 2, side: 2 }, { box: [0, 0, 0, 16, 15, 16], solid: true });
model(92, 'box', { top: 121, bottom: 124, side: 122 }, { box: [1, 0, 1, 15, 8, 15] });
model(93, 'box', { top: 131, bottom: 5, side: 5 }, { box: [0, 0, 0, 16, 2, 16] });
model(94, 'box', { top: 147, bottom: 5, side: 5 }, { box: [0, 0, 0, 16, 2, 16] });
model(116, 'box', { top: 166, bottom: 183, side: 182 }, { box: [0, 0, 0, 16, 12, 16] });
model(117, 'cross', 157);
model(118, 'box', { top: 138, bottom: 139, side: 154 }, { box: [0, 0, 0, 16, 16, 16] });
model(120, 'box', { top: 158, bottom: 175, side: 159 }, { box: [0, 0, 0, 16, 13, 16] });
model(29, 'box', { top: 106, bottom: 109, side: 108 }, { box: [0, 0, 0, 16, 16, 16] });
model(33, 'box', { top: 107, bottom: 109, side: 108 }, { box: [0, 0, 0, 16, 16, 16] });
model(34, 'box', 107, { box: [0, 0, 0, 16, 4, 16] });
model(122, 'box', 167, { box: [2, 0, 2, 14, 16, 14] });
model(127, 'box', 168, { box: [4, 4, 4, 12, 12, 12] });
// Invisible or portal-like blocks that no building uses.
for (const id of [36, 90, 119, 131, 132]) each(id, (_, state) => set(state, Kind.Air, expand(0), { solid: false }));
