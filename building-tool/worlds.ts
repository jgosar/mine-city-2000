// Minecraft worlds for working on a building: created from the template, and copied back into the project when finished.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { gunzipSync, gzipSync } from 'node:zlib';
import { readZip } from '../viewer/src/zip.ts';
import { BUILDINGS_DIR, modelFile } from './catalog.ts';
import type { Building } from './catalog.ts';
import { GROUND, countDifferences, readModel } from './model.ts';
import type { Model } from './model.ts';
import { RENDERS_DIR, saveSnapshot } from './snapshot.ts';

/** An answer for the user, not a bug. "confirm" means that the same request is fine once the user has agreed. */
export class Refusal extends Error {
  readonly confirm: boolean;

  constructor(message: string, confirm = false) {
    super(message);
    this.confirm = confirm;
  }
}

/** The region that holds the building. */
const REGION = path.join('region', 'r.0.0.mca');
/** Marks the worlds made by this tool, the only ones it ever changes. */
const MARKER = 'mc2k-building.json';

const templateZip = path.join(import.meta.dirname, 'template.zip');

async function templateFiles(): Promise<Map<string, Uint8Array<ArrayBuffer>>> {
  const files = new Map<string, Uint8Array<ArrayBuffer>>();
  for (const entry of await readZip(new Blob([fs.readFileSync(templateZip)]))) {
    files.set(path.normalize(entry.name.slice(entry.name.indexOf('/') + 1)), await entry.read()); // without the outer folder
  }
  return files;
}

/** Changes the name that Minecraft shows, and the date that it sorts its list by. */
export function renameLevel(levelDat: Uint8Array, name: string, now = Date.now()): Buffer {
  const nbt = gunzipSync(levelDat);
  /** Where the value of a tag starts: after its type, the length of its name, and its name. */
  const valueOf = (type: number, tag: string) => {
    const head = Buffer.concat([Buffer.from([type, 0, tag.length]), Buffer.from(tag)]);
    const p = nbt.indexOf(head);
    if (p < 0) throw new Error(`level.dat has no ${tag}`);
    return p + head.length;
  };
  nbt.writeBigInt64BE(BigInt(now), valueOf(4, 'LastPlayed'));
  const p = valueOf(8, 'LevelName');
  const text = Buffer.from(name);
  const length = Buffer.alloc(2);
  length.writeUInt16BE(text.length);
  return gzipSync(Buffer.concat([nbt.subarray(0, p), length, text, nbt.subarray(p + 2 + nbt.readUInt16BE(p))]));
}

/** The saves folder: MINECRAFT_SAVES_DIR, or where Minecraft keeps it on this system (as DefaultArgs.cs does for the CLI). */
export function findSaves(): string | null {
  const home = os.homedir();
  const dir = process.env['MINECRAFT_SAVES_DIR']
    ?? (process.platform === 'win32' ? path.join(process.env['APPDATA'] ?? path.join(home, 'AppData', 'Roaming'), '.minecraft', 'saves')
      : process.platform === 'darwin' ? path.join(home, 'Library', 'Application Support', 'minecraft', 'saves')
      : path.join(home, '.minecraft', 'saves'));
  return fs.existsSync(dir) ? dir : null;
}

export interface WorldInfo {
  folder: string;
  /** When a block was last saved, in milliseconds. */
  changed: number;
}

export interface Comparison {
  /** Blocks that differ from the model in the project, or from the empty template if there is none. */
  differences: number;
  isNew: boolean;
  changed: number;
}

export class Worlds {
  #saves: string;
  #buildings: string;
  #renders: string;

  constructor(saves: string, { buildings = BUILDINGS_DIR, renders = RENDERS_DIR }: { buildings?: string; renders?: string } = {}) {
    this.#saves = saves;
    this.#buildings = buildings;
    this.#renders = renders;
  }

  #folder = (building: Building) => path.join(this.#saves, `mc2k-${building.key}`);

  /** Whether the folder is a world that this tool made for this building. */
  #isOurs(building: Building): boolean {
    try {
      const marker = JSON.parse(fs.readFileSync(path.join(this.#folder(building), MARKER), 'utf8')) as { building?: unknown };
      return marker.building === building.key;
    } catch {
      return false;
    }
  }

  find(building: Building): WorldInfo | null {
    const folder = this.#folder(building);
    if (!this.#isOurs(building) || !fs.existsSync(path.join(folder, REGION))) return null;
    return { folder, changed: fs.statSync(path.join(folder, REGION)).mtimeMs };
  }

  /** Creates the world, with the building in it if the project has a model of it. */
  async create(building: Building, { replace = false } = {}): Promise<WorldInfo> {
    if (!building.buildable) throw new Refusal('There is nothing to build for empty land.');
    const folder = this.#folder(building);
    if (fs.existsSync(folder)) {
      if (!this.#isOurs(building)) throw new Refusal(`${folder} already exists and was not made by this tool, so it stays as it is. Rename it in order to go on.`);
      if (!replace) {
        const changed = this.find(building)?.changed;
        throw new Refusal(`The world mc2k-${building.key} already exists${changed ? ` and was last changed on ${new Date(changed).toLocaleString()}` : ''}. Starting over deletes everything built in it.`, true);
      }
    }

    const files = await templateFiles();
    files.set('level.dat', new Uint8Array(renameLevel(files.get('level.dat')!, `${building.key} ${building.name}`)));
    if (fs.existsSync(modelFile(building, this.#buildings))) files.set(REGION, fs.readFileSync(modelFile(building, this.#buildings)));
    files.set(MARKER, new TextEncoder().encode(`${JSON.stringify({ building: building.key })}\n`));

    // Everything is written next to the old world first, so a failure never leaves half a world behind.
    const fresh = fs.mkdtempSync(path.join(this.#saves, `mc2k-${building.key}-new-`));
    const old = `${fresh}-old`;
    try {
      for (const [name, bytes] of files) {
        fs.mkdirSync(path.dirname(path.join(fresh, name)), { recursive: true });
        fs.writeFileSync(path.join(fresh, name), bytes);
      }
      if (fs.existsSync(folder)) fs.renameSync(folder, old);
      fs.renameSync(fresh, folder);
    } catch (error) {
      if (fs.existsSync(old) && !fs.existsSync(folder)) fs.renameSync(old, folder);
      fs.rmSync(fresh, { recursive: true, force: true });
      if ((error as NodeJS.ErrnoException).code === 'EPERM' || (error as NodeJS.ErrnoException).code === 'EBUSY') {
        throw new Refusal('The world is in use. Close it in Minecraft or MCEdit and try again.');
      }
      throw error;
    }
    fs.rmSync(old, { recursive: true, force: true });
    return this.find(building)!;
  }

  async #read(building: Building): Promise<{ bytes: Buffer<ArrayBuffer>; model: Model; changed: number }> {
    const world = this.find(building);
    if (!world) throw new Refusal(`There is no world for ${building.key} yet.`);
    const bytes = fs.readFileSync(path.join(world.folder, REGION));
    try {
      return { bytes, model: await readModel(bytes, building.size), changed: world.changed };
    } catch (error) {
      throw new Refusal(/1\.13/.test((error as Error).message)
        ? 'This world was opened in Minecraft 1.13 or newer, which stores blocks in a format that this project cannot read. Use Minecraft 1.12 or older.'
        : `The world cannot be read. If it is open in Minecraft, save and quit first. (${(error as Error).message})`);
    }
  }

  async model(building: Building): Promise<Model> {
    return (await this.#read(building)).model;
  }

  async #compare(building: Building, model: Model): Promise<{ differences: number; isNew: boolean }> {
    const file = modelFile(building, this.#buildings);
    const isNew = !fs.existsSync(file);
    const before = isNew ? (await templateFiles()).get(REGION)! : fs.readFileSync(file);
    return { differences: countDifferences(model, await readModel(before, building.size)), isNew };
  }

  async compare(building: Building): Promise<Comparison> {
    const { model, changed } = await this.#read(building);
    return { ...await this.#compare(building, model), changed };
  }

  /** Copies the world's building into the project, together with its picture for the visual test. */
  async import(building: Building): Promise<Comparison> {
    const { bytes, model, changed } = await this.#read(building);
    const comparison = await this.#compare(building, model);
    if (comparison.isNew && comparison.differences === 0) throw new Refusal('Nothing has been built in this world yet.');
    if (!model.blocks.subarray(GROUND * model.width * model.width).some((state) => state !== 0)) throw new Refusal('This world has no blocks above the ground where the building should be.');
    const file = modelFile(building, this.#buildings);
    fs.writeFileSync(`${file}.new`, bytes);
    fs.renameSync(`${file}.new`, file);
    saveSnapshot(building.key, model, this.#renders);
    return { ...comparison, changed };
  }
}
