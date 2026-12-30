// The blocks of a building model, taken from the region file it is stored in.
import { readRegion } from '../viewer/src/anvil.ts';

export const HEIGHT = 256;
/** Buildings stand on the terrain with their floor at this height; anything below is under the ground. */
export const GROUND = 15;

const WOOL = 35;
const BEDROCK = 7;

export interface Model {
  /** Width and depth in blocks. */
  width: number;
  /** id * 16 + data, index x + z * width + y * width * width. */
  blocks: Uint16Array;
}

/** The template marks the ground under a building with black and white wool on bedrock, which the converter leaves out as well (see BuildingModel.cs). */
const isMarking = (id: number, data: number, y: number) => y < GROUND && (id === BEDROCK || (id === WOOL && (data === 0 || data === 15)));

/** Reads a building of size x size map squares from the north-west corner of a region file. */
export async function readModel(file: Uint8Array<ArrayBuffer>, size: number): Promise<Model> {
  const width = size * 16;
  const blocks = new Uint16Array(width * width * HEIGHT);
  let chunks = 0;
  await readRegion(new Blob([file]), (x, z) => x < size && z < size, (chunk) => {
    chunks++;
    const left = (chunk.x & 31) * 16;
    const back = (chunk.z & 31) * 16;
    for (const section of chunk.sections) {
      for (let i = 0; i < 4096; i++) {
        const id = section.blocks[i]!;
        const data = (section.data[i >> 1]! >> ((i & 1) * 4)) & 15;
        const y = section.y * 16 + (i >> 8);
        if (id === 0 || isMarking(id, data, y)) continue;
        blocks[left + (i & 15) + (back + ((i >> 4) & 15)) * width + y * width * width] = id * 16 + data;
      }
    }
  });
  if (chunks !== size * size) throw new Error('The region file does not contain the whole building.');
  return { width, blocks };
}

export function countDifferences(a: Model, b: Model): number {
  let count = 0;
  for (let i = 0; i < a.blocks.length; i++) if (a.blocks[i] !== b.blocks[i]) count++;
  return count;
}
