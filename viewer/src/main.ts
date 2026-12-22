// The page: choosing a city and textures, loading it with a pool of workers, and the controls.
import { Camera } from './camera.ts';
import type { View } from './camera.ts';
import { worldsFromDrop, worldsFromFiles } from './open.ts';
import type { World } from './open.ts';
import { Renderer } from './renderer.ts';
import { forgetPack, layersFromPack, plainLayers, readPack, recallPack, rememberPack } from './textures.ts';
import type { Layers, TexturePack } from './textures.ts';
import type { RegionJob, WorkerReply } from './worker.ts';

declare const WORKER_SOURCE: string;

/** A city is 4 x 4 regions, or 2048 x 2048 blocks, starting at 0,0. */
const CITY_REGIONS = 4;
const HEIGHT_CELLS = 128; // per region side, 4 blocks each

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const canvas = $<HTMLCanvasElement>('canvas');
const camera = new Camera();
const messageOf = (e: unknown) => (e instanceof Error ? e.message : String(e));

function showError(message: string): void {
  $('error').textContent = message;
  $('error').hidden = message === '';
}

let renderer: Renderer | null = null;
try {
  renderer = new Renderer(canvas);
} catch (e) {
  showError(messageOf(e));
}

// ---- Drawing: only when something changed, so that an idle page costs nothing.

let queued = false;
let previousFrame = 0;
let showStats = false;

function redraw(): void {
  if (queued) return;
  queued = true;
  requestAnimationFrame(frame);
}

function frame(now: number): void {
  queued = false;
  if (!renderer || !world) return;
  const seconds = Math.min(0.1, (now - previousFrame) / 1000);
  const interval = now - previousFrame;
  previousFrame = now;
  if (fly(seconds)) redraw();
  const stats = renderer.draw(camera);
  if (showStats) {
    $('stats').textContent = `${interval.toFixed(1)} ms · ${(stats.quads / 1e6).toFixed(2)} M quads · ${stats.draws} draws · tiles ${stats.levels.join('/')} · ${(renderer.memory / 1048576).toFixed(0)} MB`;
  }
}

function resize(): void {
  const ratio = Math.min(devicePixelRatio, 2);
  const width = Math.max(1, Math.round(canvas.clientWidth * ratio));
  const height = Math.max(1, Math.round(canvas.clientHeight * ratio));
  if (canvas.width === width && canvas.height === height) return;
  canvas.width = camera.width = width;
  canvas.height = camera.height = height;
  redraw();
}
new ResizeObserver(resize).observe(canvas);
resize();

// ---- Textures

let packLayers: Layers | null = null;
let textured = false;

function applyTextures(): void {
  renderer?.setTextures(textured && packLayers ? packLayers : plainLayers());
  $<HTMLInputElement>('textured').checked = textured && packLayers !== null;
  redraw();
}

async function usePack(pack: TexturePack): Promise<void> {
  packLayers = await layersFromPack(pack);
  textured = true;
  $('pack-state').textContent = `Using the textures of ${pack.name}.`;
  $('forget-pack').hidden = false;
  applyTextures();
}

function noPack(): void {
  packLayers = null;
  textured = false;
  $('pack-state').textContent = 'No textures chosen: blocks are drawn in plain colours. Choose your own minecraft.jar to see the real ones.';
  $('forget-pack').hidden = true;
  applyTextures();
}

noPack();
const recalled = recallPack().then((pack) => (pack ? usePack(pack) : undefined)).catch(() => forgetPack());

$('pick-pack').onclick = () => $('pack-input').click();
$('forget-pack').onclick = () => { void forgetPack(); noPack(); };
$<HTMLInputElement>('pack-input').onchange = async (event) => {
  const input = event.currentTarget as HTMLInputElement;
  const file = input.files?.[0];
  input.value = '';
  if (!file) return;
  showError('');
  try {
    await recalled;
    const pack = await readPack(file);
    await usePack(pack);
    void rememberPack(pack);
  } catch (e) {
    const message = messageOf(e);
    showError(message);
    if (world) say(message);
  }
};
$<HTMLInputElement>('textured').onchange = (event) => {
  const { checked } = event.currentTarget as HTMLInputElement;
  if (checked && !packLayers) {
    (event.currentTarget as HTMLInputElement).checked = false;
    $('pack-input').click();
    return;
  }
  textured = checked;
  applyTextures();
};

// ---- Loading a city

let world: World | null = null;
let workers: Worker[] = [];
let heights = new Map<string, Uint8Array>();
let surroundingsLoaded = false;
/** Changes with every opened city, so that late answers for the previous one are ignored. */
let generation = 0;

const workerUrl = URL.createObjectURL(new Blob([WORKER_SOURCE], { type: 'text/javascript' }));

function say(text: string): void {
  $('status').textContent = text;
  $('status').hidden = text === '';
}

const inCity = (x: number, z: number) => x >= 0 && z >= 0 && x < CITY_REGIONS && z < CITY_REGIONS;

function stopLoading(): void {
  generation++;
  for (const worker of workers) worker.terminate();
  workers = [];
  busy = false;
}

let busy = false;

/** Meshes the given regions with a few workers. Each needs 300 to 400 MB while it runs. */
function load(list: [number, number][], surroundings: boolean, label: string): void {
  const current = world!;
  const run = generation;
  const total = list.length;
  const queue = [...list];
  let finished = 0;
  const problems: string[] = [];
  busy = true;
  const started = performance.now();
  say(`${label}… 0 %`);

  const next = (worker: Worker) => {
    const at = queue.shift();
    if (!at) {
      worker.terminate();
      workers = workers.filter((w) => w !== worker);
      return;
    }
    const [x, z] = at;
    const neighbours: RegionJob['neighbours'] = [];
    for (let dx = -1; dx <= 1; dx++) for (let dz = -1; dz <= 1; dz++) {
      const file = current.regions.get(`${x + dx},${z + dz}`);
      // The city is cut off at its edge as if nothing were there; its surroundings know the city.
      if (file && (dx || dz) && (surroundings || inCity(x + dx, z + dz))) neighbours.push({ dx, dz, file });
    }
    const settle = () => {
      finished++;
      if (finished < total) say(`${label}… ${Math.round(finished / total * 100)} %`);
      else {
        busy = false;
        loadMs = Math.round(performance.now() - started);
        document.body.dataset.state = 'loaded';
        say(problems.length === 0 ? '' : `${problems.length} of ${total} parts could not be read: ${problems[0]}`);
      }
    };
    worker.onmessage = ({ data }: MessageEvent<WorkerReply>) => {
      if (run !== generation) return;
      if (data.type === 'mesh') {
        renderer!.addRegion(x, z, data.level, data.mesh, surroundings);
        if (data.heights) heights.set(`${x},${z}`, data.heights);
        redraw();
      } else if (data.type === 'error') {
        if (data.unsupported) return fail(data.message);
        problems.push(data.message);
        settle();
        next(worker);
      } else {
        timings.push(data.ms);
        settle();
        next(worker);
      }
    };
    worker.onerror = (e) => {
      if (run !== generation) return;
      e.preventDefault();
      problems.push(e.message || 'the reader stopped');
      settle();
      worker.terminate();
      workers = workers.filter((w) => w !== worker);
      if (queue.length > 0 && workers.length === 0) startWorker();
    };
    worker.postMessage({ x, z, file: current.regions.get(`${x},${z}`)!, neighbours } satisfies RegionJob);
  };
  const startWorker = () => {
    const worker = new Worker(workerUrl);
    workers.push(worker);
    next(worker);
  };
  // Browsers that do not tell the computer's memory are taken to have enough.
  const memory = (navigator as { deviceMemory?: number }).deviceMemory ?? 8;
  const count = Math.min(total, memory >= 8 ? 4 : 2, Math.max(1, navigator.hardwareConcurrency - 1));
  for (let i = 0; i < count; i++) startWorker();
}

let loadMs = 0;
const timings: Record<string, number>[] = [];

function fail(message: string): void {
  closeCity();
  showError(message);
}

function closeCity(): void {
  stopLoading();
  world = null;
  renderer?.clear();
  heights = new Map();
  document.body.dataset.state = 'start';
  say('');
  $('start').hidden = false;
  for (const id of ['bar', 'help']) $(id).hidden = true;
  $('stats').hidden = true;
}

function openWorld(chosen: World): void {
  if (!renderer) return;
  const city = [...chosen.regions.keys()].map((k) => k.split(',').map(Number) as [number, number]).filter(([x, z]) => inCity(x, z));
  if (city.length === 0) {
    showError(`“${chosen.name}” has no city at the place where MineCity 2000 puts it.`);
    return;
  }
  closeCity();
  world = chosen;
  document.body.dataset.state = 'loading';
  surroundingsLoaded = false;
  renderer.showSurroundings = false;
  $<HTMLInputElement>('surroundings').checked = false;
  $('start').hidden = true;
  $('worlds').hidden = true;
  $('city').textContent = chosen.name;
  for (const id of ['bar', 'help']) $(id).hidden = false;
  $('stats').hidden = !showStats;
  resize();
  camera.view = 'isometric';
  camera.turn = 0;
  camera.target = [1024, 40, 1024];
  // The city is 2048 * sqrt(2) wide when seen from a corner, and half as high.
  camera.zoom = Math.min(camera.width / 3000, camera.height / 1750);
  setView('isometric');
  canvas.focus();
  // The middle first: that is where one looks.
  city.sort(([ax, az], [bx, bz]) => Math.hypot(ax - 1.5, az - 1.5) - Math.hypot(bx - 1.5, bz - 1.5));
  load(city, false, 'Loading the city');
}

async function open(find: Promise<World[]>): Promise<void> {
  showError('');
  $('worlds').hidden = true;
  try {
    const worlds = await find;
    if (worlds.length === 0) throw new Error('No Minecraft world found here. Choose the folder that contains “level.dat” and “region”.');
    if (worlds.length === 1) return openWorld(worlds[0]!);
    const list = $('worlds');
    list.replaceChildren('Which one? ', ...worlds.map((w) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = w.name;
      button.onclick = () => openWorld(w);
      return button;
    }));
    list.hidden = false;
  } catch (e) {
    showError(messageOf(e));
  }
}

for (const [button, input] of [['pick-folder', 'folder-input'], ['pick-zip', 'zip-input']] as const) {
  $(button).onclick = () => $(input).click();
  $<HTMLInputElement>(input).onchange = (event) => {
    const element = event.currentTarget as HTMLInputElement;
    const files = [...(element.files ?? [])];
    element.value = '';
    if (files.length > 0) void open(worldsFromFiles(files));
  };
}
$('open-other').onclick = closeCity;

addEventListener('dragover', (event) => { event.preventDefault(); $('drop').classList.add('over'); });
addEventListener('dragleave', (event) => { if (!event.relatedTarget) $('drop').classList.remove('over'); });
addEventListener('drop', (event) => {
  event.preventDefault();
  $('drop').classList.remove('over');
  if (event.dataTransfer) {
    if (world) closeCity();
    void open(worldsFromDrop(event.dataTransfer));
  }
});

$<HTMLInputElement>('surroundings').onchange = (event) => {
  const box = event.currentTarget as HTMLInputElement;
  if (!renderer || !world) return;
  if (box.checked && !surroundingsLoaded) {
    if (busy) {
      box.checked = false;
      return;
    }
    const outside = [...world.regions.keys()].map((k) => k.split(',').map(Number) as [number, number]).filter(([x, z]) => !inCity(x, z));
    surroundingsLoaded = true;
    if (outside.length > 0) load(outside, true, 'Loading the surroundings');
  }
  renderer.showSurroundings = box.checked;
  redraw();
};

// ---- Views and controls

const HELP: Record<View, string> = {
  '3d': 'Drag to look around · W A S D to fly, Space up, Shift down · wheel changes the speed',
  isometric: 'Drag to move · wheel to zoom · Q and E to rotate',
  top: 'Drag to move · wheel to zoom · north is up',
};

function heightAt(x: number, z: number): number {
  const map = heights.get(`${Math.floor(x / 512)},${Math.floor(z / 512)}`);
  if (!map) return 0;
  return map[(Math.floor(z / 4) & (HEIGHT_CELLS - 1)) * HEIGHT_CELLS + (Math.floor(x / 4) & (HEIGHT_CELLS - 1))]!;
}

function setView(view: View): void {
  camera.switchTo(view, heightAt);
  for (const button of document.querySelectorAll<HTMLElement>('[data-view]')) button.setAttribute('aria-pressed', String(button.dataset.view === view));
  $('help').textContent = HELP[view];
  redraw();
}

for (const button of document.querySelectorAll<HTMLElement>('[data-view]')) {
  button.onclick = () => { setView(button.dataset.view as View); canvas.focus(); };
}

const held = new Set<string>();
let speed = 60; // blocks per second

function fly(seconds: number): boolean {
  if (held.size === 0) return false;
  const { right, forward } = camera.axes();
  const go = (code: string, other: string) => Number(held.has(code)) - Number(held.has(other));
  const ahead = go('KeyW', 'KeyS') + go('ArrowUp', 'ArrowDown');
  const aside = go('KeyD', 'KeyA') + go('ArrowRight', 'ArrowLeft');
  const rise = Number(held.has('Space')) - Number(held.has('ShiftLeft') || held.has('ShiftRight'));
  if (!ahead && !aside && !rise) return false;
  if (camera.flat) {
    const step = 900 * seconds;
    camera.pan(-aside * step, ahead * step);
  } else {
    for (let i = 0; i < 3; i++) camera.position[i]! += (forward[i]! * ahead + right[i]! * aside + (i === 1 ? rise : 0)) * speed * seconds;
  }
  return true;
}

addEventListener('keydown', (event) => {
  if (!world || event.ctrlKey || event.metaKey || event.altKey) return;
  if ((event.target as HTMLElement).closest('button, input') && event.code === 'Space') return;
  const view = ({ Digit1: '3d', Digit2: 'isometric', Digit3: 'top' } as const)[event.code as 'Digit1'];
  if (view) return setView(view);
  if (event.code === 'KeyF' && !event.repeat) {
    showStats = !showStats;
    $('stats').hidden = !showStats;
    return redraw();
  }
  if ((event.code === 'KeyQ' || event.code === 'KeyE') && camera.view === 'isometric' && !event.repeat) {
    camera.turnLeft(event.code === 'KeyQ' ? 1 : -1);
    return redraw();
  }
  if (!/^(Key[WASD]|Arrow.*|Space|Shift.*)$/.test(event.code)) return;
  event.preventDefault();
  if (held.size === 0) previousFrame = performance.now();
  held.add(event.code);
  redraw();
});
addEventListener('keyup', (event) => held.delete(event.code));
addEventListener('blur', () => held.clear());

// Where the pointer was at the last event, in page pixels.
let lastX = 0;
let lastY = 0;
canvas.onpointerdown = (event) => {
  lastX = event.clientX;
  lastY = event.clientY;
  canvas.setPointerCapture(event.pointerId);
  canvas.classList.add('dragging');
};
canvas.onpointerup = canvas.onpointercancel = () => canvas.classList.remove('dragging');
canvas.onpointermove = (event) => {
  if (!canvas.hasPointerCapture(event.pointerId)) return;
  const [dx, dy] = [event.clientX - lastX, event.clientY - lastY];
  lastX = event.clientX;
  lastY = event.clientY;
  const ratio = canvas.width / canvas.clientWidth;
  if (camera.flat) camera.pan(dx * ratio, dy * ratio);
  else {
    camera.yaw += dx * 0.004;
    camera.pitch = Math.min(1.55, Math.max(-1.55, camera.pitch + dy * 0.004));
  }
  redraw();
};
canvas.addEventListener('wheel', (event) => {
  event.preventDefault();
  const amount = Math.exp(-event.deltaY * (event.deltaMode === 1 ? 0.05 : 0.0015));
  if (camera.flat) {
    const ratio = canvas.width / canvas.clientWidth;
    camera.zoomAt(amount, (event.offsetX - canvas.clientWidth / 2) * ratio, (event.offsetY - canvas.clientHeight / 2) * ratio);
  } else {
    speed = Math.min(1000, Math.max(5, speed * amount));
    $('help').textContent = `${HELP['3d']} (${Math.round(speed)} blocks per second)`;
  }
  redraw();
}, { passive: false });

document.body.dataset.state = 'start';
// For the browser test in tests/e2e.mjs.
Object.assign(globalThis, { viewer: { camera, renderer, redraw, timings, loadMs: () => loadMs, heightAt } });
