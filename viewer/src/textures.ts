// The block textures as an array of 16 x 16 layers: either drawn from built-in colours, or read from the user's
// own minecraft.jar (or an old texture pack). Nothing of Minecraft's is included in this app.
import { Layer } from './blocks.ts';
import { readZip } from './zip.ts';

export const TILE_PIXELS = 16;
const LAYER_BYTES = TILE_PIXELS * TILE_PIXELS * 4;

/** RGBA pixels of all layers, one after the other. */
export type Layers = Uint8Array<ArrayBuffer>;

export interface Picture {
  width: number;
  height: number;
  data: Uint8ClampedArray;
}

/** The files taken from a jar or texture pack, as they are remembered between visits. */
export interface TexturePack {
  name: string;
  terrain: Blob;
  chest: Blob | null;
  largeChest: Blob | null;
  grass: Blob | null;
  foliage: Blob | null;
}

// Average colour of each terrain.png tile, for the look without textures.
const COLOURS = (
  '939393 7d7d7d 866043 7f6b42 9d804f a7a7a7 9f9f9f 936457 aa5d47 82412f aa4d33 dcdcdc c8281e e6d61e 002aff 486626 ' +
  '7b7b7b 545454 dbd3a0 7f7c7b 665132 9b7d4d dbdbdb f9ec4f 62dbd6 51d975 808080 808080 c33638 8a6a54 315612 ff7a18 ' +
  '8f8c7d 88827f 737373 6c583a 687968 14121e 8f8f8f 757575 919191 808080 808080 6b472b 4e4e4e 717171 757575 ff0000 ' +
  'b6b639 daf1f4 818c8f 856b6b 878787 636363 7a7a7a 7c5019 787878 808080 808080 77603c 735f40 7d6655 606060 333a22 ' +
  'dedede 1a2831 f0fbfb 7dadff 957961 0d6418 0e6619 a3ba7b 9fa4b1 95c165 654433 6b4937 777777 72584a 6f6469 779755 ' +
  'd9a441 876734 bbbbbb 795f35 7f5d2e 6e6c6a 4b290e 734c2d 01b312 13ac10 1d8a0c 268c09 2e8008 427b08 507707 576608 ' +
  '6a5940 866633 a4a4a4 e04a26 73776a 777777 c17615 6f3635 554034 907646 8e9264 9a825a 6b665f 606060 606060 9a9a9a ' +
  '786c57 1a1616 404040 5d3f26 2e1d0c cfcec9 c57918 8e4d0d b9851c e5cecf bd8e72 85391b b15924 b72624 8e6b53 8b8b8b ' +
  '796d59 973431 d08499 989494 747474 5c5c5c 8f1717 af7475 8d9224 979a25 464646 383838 a98d82 d0ccc2 cbab79 6f6f6f ' +
  '1d47a6 35471b 42ae39 a19494 d4f0f4 82331d 802d1b 976654 b0a18b 57441b 3f3f3f 2d2d2d 6b6b6b 7d6752 597560 94a07c ' +
  '667087 4f331f b1a627 846c48 f0f0f0 eaeaea 68403b 0d0910 92511f 896c33 8b8c41 6e8174 8b8172 000000 284843 dde0a5 ' +
  'dad29f 2e398e 6b8ac9 9a6947 000000 000000 2a2c2e 12111b 808080 808080 808080 808080 808080 808080 808080 808080 ' +
  'd9d29d 7f3eb6 b451bd 786559 918f86 83817a 684e2f 9a6e4d 808080 808080 808080 808080 808080 2a5eff 2a5eff 2a5eff ' +
  'd5cd94 2f6f89 db7d3f 462b1b 775937 777777 c4b37b 808080 808080 808080 808080 808080 808080 808080 2a5eff 2a5eff ' +
  '2d171b 9ba1a1 6b0f1f 6c0f17 701311 d8d09b dcd4a2 808080 808080 808080 808080 808080 808080 f54100 f54100 f54100 ' +
  '6c6c6c 636363 626262 656565 666666 666666 656565 666666 666666 656565 000000 a5a5a5 a4a4a4 ffffff f54100 f54100'
).split(' ');

type Rgb = readonly [number, number, number];

const hex = (s: string): Rgb => [parseInt(s.slice(0, 2), 16), parseInt(s.slice(2, 4), 16), parseInt(s.slice(4, 6), 16)];

// The exporter writes the forest biome everywhere; these are its colours in Minecraft 1.3.2.
const GRASS: Rgb = [121, 192, 90];
const FOLIAGE: Rgb = [89, 174, 48];
/** Where the forest biome's colour is in grasscolor.png and foliagecolor.png. */
const BIOME_X = 76;
const BIOME_Y = 112;
const SPRUCE: Rgb = [97, 153, 97];
const BIRCH: Rgb = [128, 167, 85];

/** A repeatable random number in 0..1 for a pixel. */
const noise = (x: number, y: number, seed: number): number => {
  let h = (x * 374761393 + y * 668265263 + seed * 2147483647) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
};

type Paint = (x: number, y: number) => readonly [number, number, number, number];

function paint(layers: Layers, layer: number, at: Paint): void {
  for (let y = 0; y < TILE_PIXELS; y++) {
    for (let x = 0; x < TILE_PIXELS; x++) layers.set(at(x, y).map(Math.round), layer * LAYER_BYTES + (y * TILE_PIXELS + x) * 4);
  }
}

/** Minecraft 1.3.2 computes its water while running, so terrain.png has no water tile. This is a still version. */
const waterTile: Paint = (x, y) => {
  const wave = (Math.sin((x + 2 * y) * Math.PI / 8) + Math.sin((3 * x - y) * Math.PI / 8 + 1) + Math.sin((x + y) * Math.PI / 4 + 2)) / 6 + 0.5;
  const f = wave * wave;
  return [32 + f * 32, 50 + f * 64, 255, 146 + f * 50];
};

export function plainLayers(): Layers {
  const layers = new Uint8Array(Layer.count * LAYER_BYTES);
  const flat = (layer: number, [r, g, b]: Rgb, alpha = 255) => paint(layers, layer, () => [r, g, b, alpha]);
  for (let i = 0; i < 256; i++) flat(i, hex(COLOURS[i]!));

  const cut = (layer: number, [r, g, b]: Rgb, solid: (x: number, y: number) => boolean) =>
    paint(layers, layer, (x, y) => [r, g, b, solid(x, y) ? 255 : 0]);
  const frame = (x: number, y: number) => x === 0 || y === 0 || x === 15 || y === 15;
  const blades = (x: number, y: number) => y >= 4 + Math.floor(noise(x, 0, 7) * 9) && x % 2 === 0;
  const flower = (layer: number, bloom: Rgb) =>
    paint(layers, layer, (x, y) => (y >= 5 && y < 9 && x >= 6 && x < 10 ? [...bloom, 255] : y >= 9 && (x === 7 || x === 8) ? [60, 130, 40, 255] : [0, 0, 0, 0]));

  cut(49, hex('daf1f4'), (x, y) => frame(x, y) || (x + y === 9 && x > 2 && x < 7));
  cut(65, hex('1a2831'), (x, y) => frame(x, y) || x % 4 === 2 || y % 4 === 2);
  cut(85, hex('6e6c6a'), (x, y) => x % 4 < 2 || y === 0 || y === 15);
  cut(11, hex('dcdcdc'), (x, y) => x === y || x === 15 - y || x === 8 || y === 8);
  const track = (x: number, y: number) => x === 2 || x === 3 || x === 12 || x === 13 || y % 4 === 1;
  for (const rail of [112, 128, 163, 179, 195]) cut(rail, hex('796d59'), track);
  cut(83, hex('795f35'), (x, y) => x === 2 || x === 3 || x === 12 || x === 13 || y % 4 === 1);
  flower(12, [200, 40, 30]);
  flower(13, [230, 214, 30]);
  flower(28, [195, 54, 56]);
  flower(29, [138, 106, 84]);
  for (const tile of [15, 30, 31, 55, 63, 73, 79, 88, 89, 90, 91, 92, 93, 94, 95, 111, 157, 226, 227, 228]) cut(tile, hex(COLOURS[tile]!), blades);
  // Torches: a wooden stick with a light at the end.
  for (const tile of [80, 99, 115]) {
    const flame = tile === 80 ? hex('ffd966') : hex(COLOURS[tile]!);
    paint(layers, tile, (_, y) => (y < 8 ? [...flame, 255] : [104, 82, 50, 255]));
  }

  composeTinted(layers, { grass: GRASS, foliage: FOLIAGE, flat: true });
  const brown = hex('9a6a2b');
  for (let l: number = Layer.chestTop; l <= Layer.largeBackB; l++) flat(l, brown);
  for (const l of [Layer.chestFront, Layer.largeFrontA, Layer.largeFrontB]) paint(layers, l, (x, y) => (y === 6 ? [60, 40, 20, 255] : [...brown, 255]));
  return layers;
}

/** Fills the layers that Minecraft colours by biome, and the ones it does not have at all. */
function composeTinted(layers: Layers, { grass, foliage, flat }: { grass: Rgb; foliage: Rgb; flat: boolean }): void {
  const tinted = (from: number, [r, g, b]: Rgb, solid = false): Paint => (x, y) => {
    const p = from * LAYER_BYTES + (y * TILE_PIXELS + x) * 4;
    return [layers[p]! * r / 255, layers[p + 1]! * g / 255, layers[p + 2]! * b / 255, solid ? 255 : layers[p + 3]!];
  };
  const over = (top: Paint, bottom: Paint): Paint => (x, y) => { const t = top(x, y); return t[3] > 127 ? t : bottom(x, y); };
  const dark = (from: number): Paint => (x, y) => { const [r, g, b] = tinted(from, [255, 255, 255])(x, y); return [r, g, b, 255]; };

  paint(layers, Layer.grassTop, tinted(0, grass));
  paint(layers, Layer.grassSide, flat ? (x, y) => (y < 3 ? tinted(0, grass)(x, y) : dark(2)(x, y)) : over(tinted(38, grass), dark(3)));
  const jungleTile = 196;
  const leaves: [number, Rgb][] = [[52, foliage], [132, SPRUCE], [52, BIRCH], [jungleTile, foliage]];
  leaves.forEach(([tile, tint], i) => {
    // The next tile is the same picture without holes, for the "fast" graphics setting.
    paint(layers, Layer.leaves + i, tinted(tile, tint, flat));
    paint(layers, Layer.solidLeaves + i, tinted(tile + 1, tint, true));
  });
  paint(layers, Layer.tallGrass, flat ? tinted(88, [255, 255, 255]) : tinted(39, grass));
  paint(layers, Layer.fern, flat ? tinted(88, [255, 255, 255]) : tinted(56, grass));
  paint(layers, Layer.vine, flat ? tinted(88, foliage) : tinted(143, foliage));
  paint(layers, Layer.lilyPad, tinted(76, [32, 128, 48]));
  paint(layers, Layer.redstone, tinted(164, [200, 0, 0]));
  paint(layers, Layer.water, flat ? () => [42, 74, 235, 165] : waterTile);
  // Windows from a distance: glass in front of a dim room.
  paint(layers, Layer.farGlass, over(tinted(49, [255, 255, 255]), () => [104, 116, 124, 255]));
}

/** Cuts the layers out of the user's textures. Larger packs are scaled down to 16 pixels per tile. */
export function layersFrom(
  { terrain, chest, largeChest, grass, foliage }: Record<'terrain', Picture> & Record<'chest' | 'largeChest' | 'grass' | 'foliage', Picture | null>,
): Layers {
  const layers = plainLayers();
  const pixel = (p: Picture, x: number, y: number) => {
    const i = (y * p.width + x) * 4;
    return [p.data[i]!, p.data[i + 1]!, p.data[i + 2]!, p.data[i + 3]!] as const;
  };
  const scale = terrain.width / 256;
  for (let tile = 0; tile < 256; tile++) {
    if (tile >= 205 && tile <= 207 || tile === 222 || tile === 223) continue; // stand-ins for the computed water
    paint(layers, tile, (x, y) => {
      const left = (tile % 16) * 16 + x;
      const upper = (tile >> 4) * 16 + y;
      const sum = [0, 0, 0, 0];
      const steps = Math.max(1, Math.floor(scale));
      for (let a = 0; a < steps; a++) {
        for (let b = 0; b < steps; b++) {
          const c = pixel(terrain, Math.floor((left + a / steps) * scale), Math.floor((upper + b / steps) * scale));
          for (let k = 0; k < 3; k++) sum[k]! += c[k]! * c[3];
          sum[3]! += c[3];
        }
      }
      const alpha = sum[3]!;
      return alpha === 0 ? [0, 0, 0, 0] : [sum[0]! / alpha, sum[1]! / alpha, sum[2]! / alpha, alpha / (steps * steps)];
    });
  }
  const biome = (p: Picture | null, fallback: Rgb): Rgb => {
    if (p === null || p.width !== 256 || p.height !== 256) return fallback;
    const [r, g, b] = pixel(p, BIOME_X, BIOME_Y);
    return [r, g, b];
  };
  composeTinted(layers, { grass: biome(grass, GRASS), foliage: biome(foliage, FOLIAGE), flat: false });

  // Chests are wrapped in one picture: the lid's top at 14,0 and its sides at y 14, the box's sides at y 33.
  const wrap = (p: Picture, layer: number, u: number, offset: number, width: number, isTop: boolean, latch: number | null) => {
    const s = p.height / 64;
    const read = (x: number, y: number) => pixel(p, Math.floor(x * s), Math.floor(y * s));
    paint(layers, layer, (x, y) => {
      if (latch !== null && x >= latch && x < latch + 2 && y >= 5 && y < 9) return [...read(1 + Math.min(1, Math.max(0, x - latch)), 1 + y - 5)];
      const px = u + Math.min(width - 1, Math.max(0, x + offset));
      if (isTop) return [...read(px, Math.min(13, Math.max(0, y - 1)))];
      const row = Math.max(0, y - 2); // the chest is 14 high: the texture's upper two rows stay unused
      return [...(row < 5 ? read(px, 14 + row) : read(px, 33 + Math.min(9, row - 4)))];
    });
  };
  if (chest && chest.width === chest.height) {
    wrap(chest, Layer.chestTop, 14, -1, 14, true, null);
    wrap(chest, Layer.chestFront, 14, -1, 14, false, 7);
    wrap(chest, Layer.chestSide, 0, -1, 14, false, null);
  }
  if (largeChest && largeChest.width === 2 * largeChest.height) {
    wrap(largeChest, Layer.largeTopA, 14, -1, 30, true, null);
    wrap(largeChest, Layer.largeTopB, 14, 15, 30, true, null);
    wrap(largeChest, Layer.largeFrontA, 14, -1, 30, false, 15);
    wrap(largeChest, Layer.largeFrontB, 14, 15, 30, false, -1);
    wrap(largeChest, Layer.largeBackA, 58, -1, 30, false, null);
    wrap(largeChest, Layer.largeBackB, 58, 15, 30, false, null);
  }
  return layers;
}

/** Smaller versions of all layers. Colours are weighted by opacity, and cut-out textures keep their coverage. */
export function mipmaps(layers: Layers): Layers[] {
  const levels = [layers];
  for (let size = TILE_PIXELS / 2; size >= 1; size /= 2) {
    const from = levels.at(-1)!;
    const to = new Uint8Array(Layer.count * size * size * 4);
    const wide = size * 2;
    for (let layer = 0, out = 0; layer < Layer.count; layer++) {
      for (let y = 0; y < size; y++) {
        for (let x = 0; x < size; x++, out += 4) {
          let r = 0, g = 0, b = 0, a = 0;
          for (const [dx, dy] of [[0, 0], [1, 0], [0, 1], [1, 1]] as const) {
            const p = (layer * wide * wide + (2 * y + dy) * wide + 2 * x + dx) * 4;
            const w = from[p + 3]!;
            r += from[p]! * w; g += from[p + 1]! * w; b += from[p + 2]! * w; a += w;
          }
          if (a > 0) { to[out] = r / a; to[out + 1] = g / a; to[out + 2] = b / a; }
          to[out + 3] = Math.round(a / 4);
        }
      }
    }
    levels.push(to);
  }
  return levels;
}

export async function readPack(file: File): Promise<TexturePack> {
  const entries = new Map((await readZip(file)).map((e) => [e.name, e]));
  const get = async (name: string) => {
    const entry = entries.get(name);
    return entry ? new Blob([await entry.read()], { type: 'image/png' }) : null;
  };
  const terrain = await get('terrain.png');
  if (!terrain) {
    throw new Error([...entries.keys()].some((n) => n.startsWith('assets/minecraft/'))
      ? 'These textures are for a newer Minecraft. Choose the minecraft.jar of version 1.4.7 or older, or a texture pack from that time.'
      : 'There is no terrain.png in this file. Choose a minecraft.jar or a texture pack (.zip) for Minecraft 1.4.7 or older.');
  }
  return {
    name: file.name, terrain,
    chest: await get('item/chest.png'), largeChest: await get('item/largechest.png'),
    grass: await get('misc/grasscolor.png'), foliage: await get('misc/foliagecolor.png'),
  };
}

async function decode(blob: Blob | null): Promise<Picture | null> {
  if (!blob) return null;
  const bitmap = await createImageBitmap(blob, { premultiplyAlpha: 'none', colorSpaceConversion: 'none' });
  const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
  const context = canvas.getContext('2d', { willReadFrequently: true })!;
  context.drawImage(bitmap, 0, 0);
  return context.getImageData(0, 0, bitmap.width, bitmap.height);
}

export async function layersFromPack(pack: TexturePack): Promise<Layers> {
  const [terrain, chest, largeChest, grass, foliage] = await Promise.all(
    [pack.terrain, pack.chest, pack.largeChest, pack.grass, pack.foliage].map(decode));
  if (!terrain || terrain.width !== terrain.height || terrain.width < 256) throw new Error('terrain.png has an unexpected size.');
  return layersFrom({ terrain, chest: chest ?? null, largeChest: largeChest ?? null, grass: grass ?? null, foliage: foliage ?? null });
}

// Remembering the textures. Every failure only means that they have to be chosen again next time.
function database<T>(mode: IDBTransactionMode, action: (store: IDBObjectStore) => IDBRequest<T>): Promise<T | undefined> {
  return new Promise((resolve) => {
    try {
      const open = indexedDB.open('minecity-viewer', 1);
      open.onupgradeneeded = () => open.result.createObjectStore('textures');
      open.onerror = () => resolve(undefined);
      open.onsuccess = () => {
        const request = action(open.result.transaction('textures', mode).objectStore('textures'));
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => resolve(undefined);
      };
    } catch {
      resolve(undefined);
    }
  });
}

export const rememberPack = (pack: TexturePack) => database('readwrite', (s) => s.put(pack, 'pack'));
export const recallPack = () => database<TexturePack | undefined>('readonly', (s) => s.get('pack'));
export const forgetPack = () => database('readwrite', (s) => s.delete('pack'));
