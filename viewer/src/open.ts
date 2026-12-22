// Finds the region files in whatever the user picked or dropped: a world folder, a folder of worlds, or a zip.
import { readZip } from './zip.ts';

export interface World {
  name: string;
  /** Region files by "x,z". */
  regions: Map<string, Blob>;
}

interface NamedFile {
  path: string;
  open(): Promise<Blob>;
}

const REGION_FILE = /^(.*?)([^/]*)\/?r\.(-?\d+)\.(-?\d+)\.mca$/;

/** Groups region files into worlds. The Nether and the End (DIM-1, DIM1) are ignored. */
export async function findWorlds(files: NamedFile[], fallbackName: string): Promise<World[]> {
  const worlds = new Map<string, { name: string; files: [string, NamedFile][] }>();
  for (const file of files) {
    const match = REGION_FILE.exec(file.path);
    if (!match) continue;
    const folder = file.path.slice(0, file.path.lastIndexOf('/') + 1);
    const parts = folder.split('/').filter(Boolean);
    if (parts.some((p) => /^DIM-?\d+$/.test(p))) continue;
    if (parts.at(-1) === 'region') parts.pop();
    const world = worlds.get(folder) ?? { name: parts.at(-1) ?? fallbackName, files: [] };
    world.files.push([`${Number(match[3])},${Number(match[4])}`, file]);
    worlds.set(folder, world);
  }
  return Promise.all([...worlds.values()].map(async ({ name, files: list }) => ({
    name,
    regions: new Map(await Promise.all(list.map(async ([key, file]) => [key, await file.open()] as const))),
  })));
}

const withoutExtension = (name: string) => name.replace(/\.[^.]*$/, '');

const fromZip = async (zip: File): Promise<World[]> => {
  const entries = await readZip(zip);
  return findWorlds(
    entries.map((e) => ({ path: e.name, open: async () => new Blob([await e.read()]) })),
    withoutExtension(zip.name),
  );
};

/** For the file inputs, with or without webkitdirectory. */
export async function worldsFromFiles(files: File[]): Promise<World[]> {
  if (files.length === 1 && /\.zip$/i.test(files[0]!.name)) return fromZip(files[0]!);
  return findWorlds(files.map((f) => ({ path: f.webkitRelativePath || f.name, open: async () => f })), 'city');
}

async function listEntry(entry: FileSystemEntry, path: string, into: NamedFile[]): Promise<void> {
  if (entry.isFile) {
    into.push({
      path: path + entry.name,
      open: () => new Promise<File>((resolve, reject) => (entry as FileSystemFileEntry).file(resolve, reject)),
    });
    return;
  }
  const reader = (entry as FileSystemDirectoryEntry).createReader();
  for (;;) {
    // One call returns at most 100 entries in Chrome.
    const batch = await new Promise<FileSystemEntry[]>((resolve, reject) => reader.readEntries(resolve, reject));
    if (batch.length === 0) break;
    for (const child of batch) await listEntry(child, `${path}${entry.name}/`, into);
  }
}

interface DirectoryHandle {
  kind: 'directory';
  name: string;
  values(): AsyncIterable<DirectoryHandle | FileHandle>;
}

interface FileHandle {
  kind: 'file';
  name: string;
  getFile(): Promise<File>;
}

async function listHandle(handle: DirectoryHandle | FileHandle, path: string, into: NamedFile[]): Promise<void> {
  if (handle.kind === 'file') into.push({ path: path + handle.name, open: () => handle.getFile() });
  else for await (const child of handle.values()) await listHandle(child, `${path}${handle.name}/`, into);
}

/** Call synchronously from the drop event: the browser empties the transfer afterwards. */
export function worldsFromDrop(transfer: DataTransfer): Promise<World[]> {
  // Chrome cannot read the older "entries" on a page opened from disk, and Firefox does not have "handles".
  const items = [...transfer.items] as (DataTransferItem & { getAsFileSystemHandle?(): Promise<DirectoryHandle | FileHandle | null> })[];
  const handles = items.map((item) => item.getAsFileSystemHandle?.().catch(() => null));
  const entries = items.map((item) => item.webkitGetAsEntry()).filter((e) => e !== null);
  const files = [...transfer.files];
  if (entries.length === 0 || (files.length === 1 && /\.zip$/i.test(files[0]!.name))) return worldsFromFiles(files);
  return (async () => {
    const found: NamedFile[] = [];
    try {
      // Chrome refuses folders in protected places such as AppData, and may not answer at all while it says so.
      const answers = await Promise.race([Promise.all(handles), new Promise<never>((_, reject) => setTimeout(reject, 3000))]);
      const usable = answers.filter((h) => h != null);
      if (usable.length > 0) for (const handle of usable) await listHandle(handle, '', found);
      else for (const entry of entries) await listEntry(entry, '', found);
      return await findWorlds(found, 'city');
    } catch {
      throw new Error('The browser does not allow dropping this folder (it protects places such as .minecraft). Use the button “Choose city folder” instead.');
    }
  })();
}
