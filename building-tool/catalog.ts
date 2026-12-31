// The list of everything that can be built: SimCity's building IDs 0..255, and the extra models some of them need.
import fs from 'node:fs';
import path from 'node:path';

export const ROOT = path.join(import.meta.dirname, '..');
export const BUILDINGS_DIR = path.join(ROOT, 'buildings');

interface Entry {
  id: number;
  name: string;
  /** Width and depth in map squares of 16 x 16 blocks. */
  size: number;
  /** How many of them there are in a collection of real cities, counted once in 2014. */
  count: number;
}

export interface Building extends Entry {
  /** ID and variant: the name of the model file without ".mca". */
  key: string;
  variant: string;
  /** The game draws this variant with its picture mirrored. */
  mirrored: boolean;
  /** How much a model would improve a typical city: count x size. */
  priority: number;
  /** ID 0 is empty land, which needs no model. */
  buildable: boolean;
}

const range = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => from + i);

// The converter picks these variants, see BuildingType.isRotatable and SCMapper.getHydropowerVariant.
/** Bridges, raised wires, the straight runway and the pier: no suffix runs along x, "r" along z. */
const ROTATABLE = new Set([...range(81, 92), 221, 223]);
/** Hydroelectric plants: "a" is for slopes that rise towards the back, "b" towards the front. */
const HYDRO = new Set([198, 199]);

const entries = JSON.parse(fs.readFileSync(path.join(import.meta.dirname, 'buildings.json'), 'utf8')) as Entry[];

const variants = (id: number): { variant: string; mirrored: boolean }[] => {
  if (ROTATABLE.has(id)) return [{ variant: '', mirrored: true }, { variant: 'r', mirrored: false }];
  if (HYDRO.has(id)) return [{ variant: 'a', mirrored: false }, { variant: 'b', mirrored: false }];
  return [{ variant: '', mirrored: false }];
};

export const buildings: readonly Building[] = entries.flatMap((entry) => variants(entry.id).map((v) => ({
  ...entry, ...v, key: `${entry.id}${v.variant}`, priority: entry.count * entry.size, buildable: entry.id !== 0,
})));

export const byKey: ReadonlyMap<string, Building> = new Map(buildings.map((b) => [b.key, b]));

export const modelFile = (building: Building, dir = BUILDINGS_DIR): string => path.join(dir, `${building.key}.mca`);

/** The building IDs in a .sc2 city: its XBLD segment holds one byte per map square, run-length encoded. */
export function idsInCity(city: Buffer): Set<number> {
  const ids = new Set<number>();
  for (let p = 12; p + 8 <= city.length; p += 8 + city.readUInt32BE(p + 4)) {
    if (city.toString('latin1', p, p + 4) !== 'XBLD') continue;
    const end = p + 8 + city.readUInt32BE(p + 4);
    for (let i = p + 8; i < end;) {
      const count = city[i++]!;
      const values = count < 128 ? count : 1;
      for (let k = 0; k < values; k++) ids.add(city[i++]!);
    }
  }
  return ids;
}
