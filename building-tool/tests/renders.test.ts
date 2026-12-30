// The visual test: every model has to look like its committed picture, down to the last pixel. When a change is intended, run
// "npm run renders" and look at the changed pictures before committing them.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { BUILDINGS_DIR, buildings, byKey, modelFile } from '../catalog.ts';
import { readModel } from '../model.ts';
import { RENDERS_DIR, checkSnapshot } from '../snapshot.ts';

const failures = path.join(import.meta.dirname, 'failures');
const FIX = 'If this is intended, run "npm run renders" in building-tool and check the pictures.';

test('every model looks like its picture', async () => {
  fs.rmSync(failures, { recursive: true, force: true });
  const problems: string[] = [];
  let count = 0;
  for (const building of buildings) {
    if (!fs.existsSync(modelFile(building))) continue;
    count++;
    const problem = checkSnapshot(building.key, await readModel(fs.readFileSync(modelFile(building)), building.size), { failures });
    if (problem) problems.push(problem);
  }
  assert.ok(count > 100, 'expected the project to hold the building models');
  assert.deepEqual(problems, [], `${problems.join('\n')}\n${FIX}`);
});

test('there are no pictures without a model', () => {
  const orphans = fs.readdirSync(RENDERS_DIR).filter((name) => !fs.existsSync(path.join(BUILDINGS_DIR, name.replace(/\.png$/, '.mca'))));
  assert.deepEqual(orphans, [], FIX);
});

test('every model file belongs to a building', () => {
  assert.deepEqual(fs.readdirSync(BUILDINGS_DIR).filter((name) => name.endsWith('.mca') && !byKey.has(name.slice(0, -4))), []);
});
