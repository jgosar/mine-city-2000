// The building tool: a page for this computer only, that helps with drawing, building and adding building models.
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { ROOT, buildings, byKey, idsInCity, modelFile } from './catalog.ts';
import type { Building } from './catalog.ts';
import { readModel } from './model.ts';
import { encodePng } from './png.ts';
import type { Picture } from './png.ts';
import { render } from './render.ts';
import { createSketch } from './sketch.ts';
import { Sprites, findSimCity } from './sprites.ts';
import { Refusal, Worlds, findSaves } from './worlds.ts';

const HOST = '127.0.0.1';
/** Pixels per block in the pictures of models. SimCity's own pictures are enlarged by the page. */
const SCALE = 3;
const WEB = path.join(import.meta.dirname, 'web');
const PAGE_FILES = new Map([
  ['/', ['index.html', 'text/html; charset=utf-8']], ['/page.js', ['page.js', 'text/javascript; charset=utf-8']], ['/style.css', ['style.css', 'text/css; charset=utf-8']],
] as const);

export interface Settings {
  simcity: string | null;
  saves: string | null;
  sketches: string;
}

const defaults = (): Settings => ({ simcity: findSimCity(), saves: findSaves(), sketches: path.join(import.meta.dirname, 'sketches') });

export function createServer(settings: Settings = defaults()): http.Server {
  const sprites = settings.simcity ? new Sprites(settings.simcity) : null;
  const worlds = settings.saves ? new Worlds(settings.saves) : null;
  const testCity = idsInCity(fs.readFileSync(path.join(ROOT, 'MineCity2000.Tests', 'Fixtures', 'test.sc2')));
  const sketchFile = (building: Building) => path.join(settings.sketches, `${building.key}.png`);

  const needWorlds = (): Worlds => {
    if (!worlds) throw new Refusal('Minecraft’s saves folder was not found. Set MINECRAFT_SAVES_DIR to its path and start the tool again.');
    return worlds;
  };
  const changedAt = (file: string): number | null => fs.statSync(file, { throwIfNoEntry: false })?.mtimeMs ?? null;

  const describe = (building: Building) => ({
    key: building.key, name: building.name, id: building.id, size: building.size, count: building.count, priority: building.priority,
    buildable: building.buildable, inTestCity: testCity.has(building.id),
    sprite: sprites !== null && building.buildable,
    model: changedAt(modelFile(building)),
    sketch: changedAt(sketchFile(building)),
    world: worlds?.find(building) ?? null,
  });

  /** Pictures of the building; null if there is none. */
  const pictures: Record<string, (building: Building) => Promise<Picture | Buffer | null>> = {
    sprite: async (b) => sprites?.building(b.id, b.mirrored) ?? null,
    model: async (b) => (fs.existsSync(modelFile(b)) ? render(await readModel(fs.readFileSync(modelFile(b)), b.size), { scale: SCALE }) : null),
    world: async (b) => (worlds?.find(b) ? render(await worlds.model(b), { scale: SCALE }) : null),
    sketch: async (b) => (fs.existsSync(sketchFile(b)) ? fs.readFileSync(sketchFile(b)) : null),
  };

  /** What the buttons do. confirmed: the user has agreed to replace something. */
  const actions: Record<string, (building: Building, confirmed: boolean) => Promise<object>> = {
    async sketch(building, confirmed) {
      const sprite = building.buildable ? sprites?.building(building.id, building.mirrored) : null;
      if (!sprite) throw new Refusal('SimCity 2000’s pictures were not found. Set SIMCITY2000_DIR to its folder and start the tool again.');
      const file = sketchFile(building);
      if (fs.existsSync(file) && !confirmed) throw new Refusal(`${file} already exists. Creating it again deletes everything drawn in it.`, true);
      fs.mkdirSync(settings.sketches, { recursive: true });
      fs.writeFileSync(file, encodePng(createSketch(sprite)));
      return { file };
    },
    world: (building, confirmed) => needWorlds().create(building, { replace: confirmed }),
    compare: (building) => needWorlds().compare(building),
    import: (building) => needWorlds().import(building),
  };

  const handle = async (request: http.IncomingMessage, response: http.ServerResponse): Promise<void> => {
    const send = (status: number, type: string, body: string | Uint8Array) => {
      response.writeHead(status, { 'Content-Type': type, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' }).end(body);
    };
    const json = (status: number, value: object) => send(status, 'application/json', JSON.stringify(value));

    // Other web sites must not be able to use this server through the user's browser: neither under a name of their own that
    // points to this computer, nor by sending requests from their pages.
    const { port } = request.socket.address() as { port: number };
    const names = [`${HOST}:${port}`, `localhost:${port}`];
    if (!names.includes(request.headers.host ?? '')) return json(403, { error: 'Wrong host name' });
    const { origin } = request.headers;
    if (request.method !== 'GET' && !names.some((name) => origin === `http://${name}`)) return json(403, { error: 'Wrong origin' });

    const url = new URL(request.url ?? '/', `http://${HOST}`);
    const file = PAGE_FILES.get(url.pathname as '/');
    if (request.method === 'GET' && file) return send(200, file[1], fs.readFileSync(path.join(WEB, file[0])));
    if (request.method === 'GET' && url.pathname === '/api/buildings') {
      return json(200, { simcity: settings.simcity, saves: settings.saves, buildings: buildings.map(describe) });
    }

    const [, area, kind, key] = /^\/(api|picture)\/(\w+)\/(\w+)$/.exec(url.pathname) ?? [];
    const building = byKey.get(key ?? '');
    if (building && area === 'picture' && request.method === 'GET' && Object.hasOwn(pictures, kind!)) {
      const result = await pictures[kind!]!(building);
      if (result) return send(200, 'image/png', Buffer.isBuffer(result) ? result : encodePng(result));
    }
    if (building && area === 'api' && request.method === 'POST' && Object.hasOwn(actions, kind!)) {
      const result = await actions[kind!]!(building, url.searchParams.has('confirmed'));
      return json(200, { result, building: describe(building) });
    }
    json(404, { error: 'Not found' });
  };

  return http.createServer((request, response) => {
    handle(request, response).catch((error: unknown) => {
      const refusal = error instanceof Refusal;
      if (!refusal) console.error(error);
      response.writeHead(refusal ? 409 : 500, { 'Content-Type': 'application/json' })
        .end(JSON.stringify({ error: error instanceof Error ? error.message : String(error), confirm: refusal && error.confirm }));
    });
  });
}

function openBrowser(url: string): void {
  const [command, ...args] = process.platform === 'win32' ? ['cmd', '/c', 'start', '', url] : process.platform === 'darwin' ? ['open', url] : ['xdg-open', url];
  execFile(command!, args, () => {}); // the address is printed as well
}

if (import.meta.main) {
  const settings = defaults();
  const server = createServer(settings);
  let port = Number(process.env['PORT'] ?? 2000);
  server.on('error', (error: NodeJS.ErrnoException) => {
    if (error.code !== 'EADDRINUSE' || process.env['PORT']) throw error;
    server.listen(++port, HOST);
  });
  server.on('listening', () => {
    const url = `http://${HOST}:${port}/`;
    console.log(`Building tool: ${url} (press Ctrl+C to stop)`);
    console.log(`SimCity 2000:  ${settings.simcity ?? 'not found, set SIMCITY2000_DIR to its folder'}`);
    console.log(`Minecraft:     ${settings.saves ?? 'not found, set MINECRAFT_SAVES_DIR to its saves folder'}`);
    if (!process.argv.includes('--no-open')) openBrowser(url);
  });
  server.listen(port, HOST);
}
