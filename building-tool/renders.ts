// "npm run renders": draws the committed pictures of all models again. Look at the changed ones before committing them.
import fs from 'node:fs';
import path from 'node:path';
import { buildings, modelFile } from './catalog.ts';
import { readModel } from './model.ts';
import { decodePng } from './png.ts';
import { RENDERS_DIR, saveSnapshot, snapshot, snapshotFile } from './snapshot.ts';

let changed = 0;
const wanted = new Set<string>();
for (const building of buildings) {
  if (!fs.existsSync(modelFile(building))) continue;
  const file = snapshotFile(building.key);
  wanted.add(path.basename(file));
  const model = await readModel(fs.readFileSync(modelFile(building)), building.size);
  // Files whose picture is the same are left alone: another version of Node.js may compress them differently.
  if (fs.existsSync(file) && Buffer.compare(decodePng(fs.readFileSync(file)).data, snapshot(model).data) === 0) continue;
  saveSnapshot(building.key, model);
  console.log(`${path.basename(file)} ${building.name}`);
  changed++;
}
for (const name of fs.existsSync(RENDERS_DIR) ? fs.readdirSync(RENDERS_DIR) : []) {
  if (!name.endsWith('.png') || wanted.has(name)) continue;
  fs.rmSync(path.join(RENDERS_DIR, name));
  console.log(`${name} removed, its model does not exist any more`);
  changed++;
}
console.log(`${wanted.size} models, ${changed} pictures changed`);
