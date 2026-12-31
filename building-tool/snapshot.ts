// The committed pictures of all models, which tests/renders.test.ts compares with the models.
import fs from 'node:fs';
import path from 'node:path';
import { decodePng, draw, encodePng, picture } from './png.ts';
import type { Picture, Rgb } from './png.ts';
import type { Model } from './model.ts';
import { render } from './render.ts';

export const RENDERS_DIR = path.join(import.meta.dirname, 'tests', 'renders');

const SCALE = 3;
const GAP = 8;
const BACKGROUND: Rgb = [214, 226, 238];

/** The building from the front and from the back, so that a change on any outer side is visible. */
export function snapshot(model: Model): Picture {
  const front = render(model, { scale: SCALE });
  const back = render(model, { scale: SCALE, view: 'back' });
  const result = picture(front.width + back.width + 3 * GAP, Math.max(front.height, back.height) + 2 * GAP, BACKGROUND);
  draw(result, front, GAP, result.height - GAP - front.height);
  draw(result, back, front.width + 2 * GAP, result.height - GAP - back.height);
  return result;
}

export const snapshotFile = (key: string, dir = RENDERS_DIR): string => path.join(dir, `${key}.png`);

export function saveSnapshot(key: string, model: Model, dir = RENDERS_DIR): void {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(snapshotFile(key, dir), encodePng(snapshot(model)));
}

const CHANGED: Rgb = [255, 0, 0];

/** The committed picture, the picture as it is now, and the current one in pale colours with the changed pixels in red. */
function comparison(expected: Picture, actual: Picture): Picture {
  const width = Math.max(expected.width, actual.width);
  const height = Math.max(expected.height, actual.height);
  const result = picture(3 * width + 2 * GAP, height, [255, 255, 255]);
  // Buildings stand at the bottom of their pictures, so that is where pictures of different heights line up.
  draw(result, expected, 0, height - expected.height);
  draw(result, actual, width + GAP, height - actual.height);
  const pixel = (p: Picture, x: number, y: number) => {
    const row = y - (height - p.height);
    return x < p.width && row >= 0 ? p.data.subarray((row * p.width + x) * 4, (row * p.width + x) * 4 + 4) : undefined;
  };
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const [before, after] = [pixel(expected, x, y), pixel(actual, x, y)];
      const same = before && after && before.every((v, i) => v === after[i]);
      const colour = same ? [...after.subarray(0, 3)].map((v) => 255 - ((255 - v) >> 2)) : CHANGED;
      result.data.set(colour, (y * result.width + 2 * (width + GAP) + x) * 4);
    }
  }
  return result;
}

/** Compares a model with its committed picture. Returns what is wrong, and saves a picture of it into the failures folder. */
export function checkSnapshot(key: string, model: Model, { renders = RENDERS_DIR, failures }: { renders?: string; failures: string }): string | null {
  const actual = snapshot(model);
  const file = snapshotFile(key, renders);
  const fail = (problem: string, shown: Picture) => {
    fs.mkdirSync(failures, { recursive: true });
    fs.writeFileSync(snapshotFile(key, failures), encodePng(shown));
    return `${key}: ${problem}, see ${snapshotFile(key, failures)}`;
  };
  if (!fs.existsSync(file)) return fail('there is no picture of this model', actual);
  const expected = decodePng(fs.readFileSync(file));
  if (expected.width === actual.width && expected.height === actual.height && Buffer.compare(expected.data, actual.data) === 0) return null;
  return fail('the model looks different from its picture', comparison(expected, actual));
}
