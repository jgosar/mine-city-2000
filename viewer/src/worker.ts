// Reads one region with the rim of its neighbours and sends back its meshes, the coarsest first.
import { UnsupportedWorldError, readRegion } from './anvil.ts';
import type { Chunk } from './anvil.ts';
import { REGION, RIM, closeUnderground, createGrid, putChunk, simplify } from './grid.ts';
import { buildMesh, heightMap } from './mesher.ts';
import type { Mesh } from './mesher.ts';

export interface RegionJob {
  x: number;
  z: number;
  file: Blob;
  /** The neighbouring regions that are part of the same map. */
  neighbours: { dx: number; dz: number; file: Blob }[];
}

export type WorkerReply =
  | { type: 'mesh'; level: number; mesh: Mesh; heights?: Uint8Array<ArrayBuffer> }
  | { type: 'done'; ms: Record<string, number> }
  | { type: 'error'; message: string; unsupported: boolean };

const post = (reply: WorkerReply, transfer: Transferable[] = []) => (self as unknown as Worker).postMessage(reply, transfer);

async function run({ x, z, file, neighbours }: RegionJob): Promise<void> {
  const ms: Record<string, number> = {};
  let last = performance.now();
  const lap = (name: string) => { const now = performance.now(); ms[name] = Math.round(now - last); last = now; };

  let chunks: Chunk[] = [];
  const keep = (chunk: Chunk) => { chunks.push(chunk); };
  const near = (d: number, local: number) => (d === 0 ? true : d < 0 ? local === 31 : local === 0);
  await Promise.all([
    readRegion(file, () => true, keep),
    ...neighbours.map((n) => readRegion(n.file, (cx, cz) => near(n.dx, cx) && near(n.dz, cz), keep)),
  ]);
  lap('read');

  let height = 16;
  for (const chunk of chunks) for (const s of chunk.sections) height = Math.max(height, s.y * 16 + 16);
  const grid = createGrid(height, (dx, dz) => neighbours.some((n) => n.dx === dx && n.dz === dz));
  for (const chunk of chunks) putChunk(grid, chunk, x * REGION, z * REGION);
  chunks = []; // the packed data is no longer needed
  lap('grid');

  const seen = closeUnderground(grid);
  lap('close');
  const half = simplify(grid, seen);
  const quarter = simplify(half, null);
  lap('simplify');

  const send = (level: number, mesh: Mesh, heights?: Uint8Array<ArrayBuffer>) =>
    post({ type: 'mesh', level, mesh, heights }, [mesh.quads.buffer, mesh.tiles.buffer, ...(heights ? [heights.buffer] : [])]);
  send(2, buildMesh(quarter, 4), heightMap(quarter));
  send(1, buildMesh(half, 2));
  lap('far');
  send(0, buildMesh(grid, 1));
  lap('full');
  post({ type: 'done', ms });
}

if (RIM % 4 !== 0) throw new Error('The rim must survive halving twice');

self.onmessage = ({ data }: MessageEvent<RegionJob>) => {
  run(data).catch((e: unknown) =>
    post({ type: 'error', message: e instanceof Error ? e.message : String(e), unsupported: e instanceof UnsupportedWorldError }));
};
