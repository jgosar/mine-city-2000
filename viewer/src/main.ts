// The page: choosing a city and textures, loading it with a pool of workers, and the controls.
import { Camera } from './camera.ts';
import type { View } from './camera.ts';
import { NearbyBlocks } from './collision.ts';
import { demoExists, downloadDemo } from './demo.ts';
import { worldsFromDrop, worldsFromFiles } from './open.ts';
import type { World } from './open.ts';
import { Renderer } from './renderer.ts';
import { forgetPack, layersFromPack, plainLayers, readPack, recallPack, rememberPack } from './textures.ts';
import type { Layers, TexturePack } from './textures.ts';
import { TouchControls } from './touch.ts';
import { EYE, Walker } from './walker.ts';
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

/** Phones and tablets: less memory and slower graphics, whatever they say about themselves. */
const handheld = matchMedia('(pointer: coarse)').matches;

let renderer: Renderer | null = null;
try {
  renderer = new Renderer(canvas);
  if (handheld) renderer.quadBudget = 1_200_000;
} catch (e) {
  showError(messageOf(e));
}

// Phones do this to a page in the background when they run out of memory.
canvas.addEventListener('webglcontextlost', () => say('The browser has cleared the picture to save memory. Reload the page to see the city again.'));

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
  const gliding = touch.update(seconds);
  if ((walker ? walk(walker, seconds) : fly(seconds)) || gliding) redraw();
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

const packDialog = $<HTMLDialogElement>('pack-dialog');

function explainPack(): void {
  $('pack-error').hidden = true;
  packDialog.showModal();
  $('pack-choose').focus();
}

$('pick-pack').onclick = explainPack;
$('pack-choose').onclick = () => $('pack-input').click();
$('pack-cancel').onclick = () => packDialog.close();
$('forget-pack').onclick = () => { void forgetPack(); noPack(); };
$<HTMLInputElement>('pack-input').onchange = async (event) => {
  const input = event.currentTarget as HTMLInputElement;
  const file = input.files?.[0];
  input.value = '';
  if (!file) return;
  $('pack-error').hidden = true;
  try {
    await recalled;
    const pack = await readPack(file);
    await usePack(pack);
    packDialog.close();
    void rememberPack(pack);
  } catch (e) {
    $('pack-error').textContent = messageOf(e);
    $('pack-error').hidden = false;
  }
};
$<HTMLInputElement>('textured').onchange = (event) => {
  const { checked } = event.currentTarget as HTMLInputElement;
  if (checked && !packLayers) {
    (event.currentTarget as HTMLInputElement).checked = false;
    explainPack();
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
  // Except iPhones and iPads, which close a page that takes too much; no browser there tells.
  const memory = (navigator as { deviceMemory?: number }).deviceMemory ?? (handheld ? 2 : 8);
  const count = Math.min(total, handheld ? (memory >= 6 ? 2 : 1) : memory >= 8 ? 4 : 2, Math.max(1, navigator.hardwareConcurrency - 1));
  for (let i = 0; i < count; i++) startWorker();
}

let loadMs = 0;
const timings: Record<string, number>[] = [];

function fail(message: string): void {
  leaveFullScreen();
  closeCity();
  showError(message);
}

function closeCity(): void {
  stopWalking();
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

/** Changes with every choice, so that a slow download does not replace a city chosen in the meantime. */
let choice = 0;

async function open(find: Promise<World[]>): Promise<void> {
  const mine = ++choice;
  showError('');
  $('worlds').hidden = true;
  try {
    const worlds = await find;
    if (mine !== choice) return;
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
    if (mine === choice) showError(messageOf(e));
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
$('open-other').onclick = () => { leaveFullScreen(); closeCity(); };

// Safari on the iPhone has this for videos only, so there is no button there.
$('full-screen').hidden = !document.fullscreenEnabled;

function leaveFullScreen(): void {
  if (document.fullscreenElement) void document.exitFullscreen().catch(() => {});
}

$('full-screen').onclick = () => {
  if (document.fullscreenElement) leaveFullScreen();
  // The whole page, not only the canvas, so that the buttons stay.
  else document.documentElement.requestFullscreen({ navigationUI: 'hide' }).catch((e) => say(`Full screen is not possible: ${messageOf(e)}`));
  canvas.focus();
};
/** In full screen the toolbar makes room as soon as the city is moved; a small button brings it back. */
function foldToolbar(fold = true): void {
  document.body.classList.toggle('folded', fold && document.fullscreenElement !== null);
}
$('unfold').onclick = () => { foldToolbar(false); canvas.focus(); };

document.onfullscreenchange = () => {
  const full = document.fullscreenElement !== null;
  foldToolbar(false);
  $('full-screen').setAttribute('aria-pressed', String(full));
  $('full-screen').title = full ? 'Leave full screen (Esc)' : 'Full screen';
};

const demoButton = $<HTMLButtonElement>('open-demo');

async function openDemo(): Promise<void> {
  const label = demoButton.textContent;
  $('demo').hidden = false;
  demoButton.disabled = true;
  demoButton.textContent = 'Downloading the demo city…';
  try {
    await open(downloadDemo((percent) => { demoButton.textContent = `Downloading the demo city… ${percent} %`; }).then((zip) => worldsFromFiles([zip])));
  } finally {
    demoButton.disabled = false;
    demoButton.textContent = label;
  }
}
demoButton.onclick = () => void openDemo();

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

const HELP: Record<View | 'walk', string> = {
  walk: 'Click to look around with the mouse, Esc to free it · W A S D to walk, Shift to run, Space to jump · G to fly',
  '3d': 'Drag to look around · W A S D to fly, Space up, Shift down · wheel changes the speed · G to walk',
  isometric: 'Drag to move · wheel to zoom · Q and E to rotate',
  top: 'Drag to move · wheel to zoom · north is up',
};

const TOUCH_HELP: typeof HELP = {
  walk: 'Drag to look around · stick to walk, push it further to run',
  '3d': 'Drag to move · pinch to zoom · twist to rotate · two fingers up or down to tilt',
  isometric: 'Drag to move · pinch to zoom · twist to rotate',
  top: 'Drag to move · pinch to zoom · north is up',
};

/** Whether fingers are in use; a computer may have both a mouse and a touchscreen. */
let touching = handheld;
let helpTimer: ReturnType<typeof setTimeout> | undefined;

function showHelp(more = ''): void {
  $('help').textContent = (touching ? TOUCH_HELP : HELP)[walker ? 'walk' : camera.view] + more;
  $('help').hidden = false;
  clearTimeout(helpTimer);
  // A small screen has no room for it all the time.
  if (touching) helpTimer = setTimeout(() => { $('help').hidden = true; }, 7000);
}

function setTouching(now: boolean): void {
  document.body.classList.toggle('touch', now);
  if (touching === now) return;
  touching = now;
  if (world) showHelp();
}
document.body.classList.toggle('touch', touching);

function heightAt(x: number, z: number): number {
  const map = heights.get(`${Math.floor(x / 512)},${Math.floor(z / 512)}`);
  if (!map) return 0;
  return map[(Math.floor(z / 4) & (HEIGHT_CELLS - 1)) * HEIGHT_CELLS + (Math.floor(x / 4) & (HEIGHT_CELLS - 1))]!;
}

function setView(view: View): void {
  touch.cancel();
  if (view !== '3d') stopWalking();
  camera.switchTo(view, heightAt);
  for (const button of document.querySelectorAll<HTMLElement>('[data-view]')) button.setAttribute('aria-pressed', String(button.dataset.view === view));
  $('walk').hidden = view !== '3d';
  showHelp();
  redraw();
}

for (const button of document.querySelectorAll<HTMLElement>('[data-view]')) {
  button.onclick = () => { setView(button.dataset.view as View); canvas.focus(); };
}

// ---- Walking

let walker: Walker | null = null;
let nearby: NearbyBlocks | null = null;
/** Changes whenever walking starts or stops, so that a start that is still reading can be called off. */
let walkRun = 0;
let loadedChunk = '';

function stopWalking(): void {
  walkRun++;
  walker = nearby = null;
  loadedChunk = '';
  if (document.pointerLockElement) document.exitPointerLock();
  $('walk').setAttribute('aria-pressed', 'false');
  $('on-foot').hidden = true;
  releaseStick();
  if (world) showHelp();
}

async function startWalking(): Promise<void> {
  if (!world || camera.view !== '3d') return;
  stopWalking();
  const run = walkRun;
  const size = CITY_REGIONS * 512;
  let [x, y, z] = camera.position;
  // From high above, go to the place one is looking at; otherwise straight down, which may be a room.
  if (y - heightAt(x, z) > 40 || Math.min(x, z) < 0 || Math.max(x, z) >= size) {
    const seen = camera.lookingAt(heightAt);
    if (seen) {
      [x, , z] = seen;
      y = 256;
    }
  }
  [x, z] = [x, z].map((v) => Math.min(size - 1, Math.max(1, v))) as [number, number];
  const blocks = new NearbyBlocks(world.regions, size);
  $('walk').setAttribute('aria-pressed', 'true');
  try {
    await blocks.load(x, z, 2);
  } catch (e) {
    if (run !== walkRun) return;
    stopWalking();
    return say(`Walking is not possible here: ${messageOf(e)}`);
  }
  if (run !== walkRun) return;
  nearby = blocks;
  walker = new Walker(x, y - EYE, z, blocks.stateAt);
  walker.land();
  camera.position = walker.eye;
  touch.cancel();
  $('on-foot').hidden = false;
  showHelp();
  previousFrame = performance.now();
  redraw();
}

const toggleWalking = () => {
  if ($('walk').getAttribute('aria-pressed') === 'true') stopWalking();
  else void startWalking();
  redraw();
};
$('walk').onclick = () => { toggleWalking(); canvas.focus(); };

/** Returns whether the picture will change again by itself. */
function walk(person: Walker, seconds: number): boolean {
  const blocks = nearby!;
  const chunk = `${Math.floor(person.x / 16)},${Math.floor(person.z / 16)}`;
  if (chunk !== loadedChunk) {
    loadedChunk = chunk;
    blocks.load(person.x, person.z, 3).then(redraw, () => { if (walker === person) loadedChunk = ''; });
  }
  // Better to wait a moment than to fall through ground that is not known yet.
  if (!blocks.ready(person.x, person.z)) return false;
  const steering = steer();
  const moving = person.update(seconds, camera.yaw, steering);
  camera.position = person.eye;
  return moving || steering.ahead !== 0 || steering.aside !== 0 || steering.jump;
}

const held = new Set<string>();
/** The thumb stick on a touchscreen, -1..1 each. */
const stick = { ahead: 0, aside: 0, run: false };

function steer(): { ahead: number; aside: number; jump: boolean; run: boolean } {
  const go = (codes: string[], others: string[]) => Number(codes.some((c) => held.has(c))) - Number(others.some((c) => held.has(c)));
  return {
    ahead: go(['KeyW', 'ArrowUp'], ['KeyS', 'ArrowDown']) + stick.ahead,
    aside: go(['KeyD', 'ArrowRight'], ['KeyA', 'ArrowLeft']) + stick.aside,
    jump: held.has('Space'),
    run: held.has('ShiftLeft') || held.has('ShiftRight') || stick.run,
  };
}

let speed = 60; // blocks per second

function fly(seconds: number): boolean {
  if (held.size === 0) return false;
  const { right, forward } = camera.axes();
  const { ahead, aside, jump, run } = steer();
  const rise = Number(jump) - Number(run);
  if (!ahead && !aside && !rise) return false;
  if (camera.flat) {
    const step = 900 * seconds;
    camera.pan(-aside * step, ahead * step);
  } else {
    for (let i = 0; i < 3; i++) camera.position[i]! += (forward[i]! * ahead + right[i]! * aside + (i === 1 ? rise : 0)) * speed * seconds;
  }
  return true;
}

/** Starts a movement from now, not from the last picture, which may be long ago. */
function start(): void {
  if (!queued) previousFrame = performance.now();
  redraw();
}

function hold(code: string): void {
  foldToolbar();
  if (held.size === 0) start();
  held.add(code);
  redraw();
}

addEventListener('keydown', (event) => {
  if (!world || packDialog.open || event.ctrlKey || event.metaKey || event.altKey) return;
  if ((event.target as HTMLElement).closest('button, input') && event.code === 'Space') return;
  const view = ({ Digit1: '3d', Digit2: 'isometric', Digit3: 'top' } as const)[event.code as 'Digit1'];
  if (view) return setView(view);
  if (event.code === 'KeyF' && !event.repeat) {
    showStats = !showStats;
    $('stats').hidden = !showStats;
    return redraw();
  }
  if (event.code === 'KeyG' && camera.view === '3d' && !event.repeat) return toggleWalking();
  if ((event.code === 'KeyQ' || event.code === 'KeyE') && camera.view === 'isometric' && !event.repeat) {
    camera.turnLeft(event.code === 'KeyQ' ? 1 : -1);
    return redraw();
  }
  if (!/^(Key[WASD]|Arrow.*|Space|Shift.*)$/.test(event.code)) return;
  event.preventDefault();
  hold(event.code);
});
addEventListener('keyup', (event) => held.delete(event.code));
addEventListener('blur', () => held.clear());

// Where the pointer was at the last event, in page pixels.
let lastX = 0;
let lastY = 0;
/** The finger that looks around while walking; others on the canvas are ignored then. */
let lookId = -1;
const touch = new TouchControls(camera, heightAt);
/** Canvas pixels from the middle of the screen. */
const fromMiddle = (event: PointerEvent): [number, number] => {
  touch.ratio = canvas.width / canvas.clientWidth;
  return [(event.offsetX - canvas.clientWidth / 2) * touch.ratio, (event.offsetY - canvas.clientHeight / 2) * touch.ratio];
};

canvas.onpointerdown = (event) => {
  const finger = event.pointerType === 'touch';
  setTouching(finger);
  foldToolbar();
  if (finger) {
    canvas.setPointerCapture(event.pointerId);
    if (!walker) return touch.down(event.pointerId, ...fromMiddle(event), event.timeStamp);
    if (lookId !== -1) return;
    lookId = event.pointerId;
  } else touch.cancel();
  lastX = event.clientX;
  lastY = event.clientY;
  if (walker && !finger) {
    // Where the browser refuses this, dragging still works.
    try { void Promise.resolve(canvas.requestPointerLock()).catch(() => {}); } catch { /* dragging it is */ }
  }
  if (document.pointerLockElement !== canvas) canvas.setPointerCapture(event.pointerId);
  canvas.classList.add('dragging');
};
canvas.onpointerup = canvas.onpointercancel = (event) => {
  if (event.pointerId === lookId) lookId = -1;
  if (event.pointerType === 'touch') {
    touch.up(event.pointerId, event.timeStamp);
    start();
  }
  canvas.classList.remove('dragging');
};
canvas.onpointermove = (event) => {
  const finger = event.pointerType === 'touch';
  if (finger && !walker) {
    touch.move(event.pointerId, ...fromMiddle(event), event.timeStamp);
    return redraw();
  }
  if (finger && event.pointerId !== lookId) return;
  const locked = document.pointerLockElement === canvas; // the cursor stays in place then
  if (!locked && !canvas.hasPointerCapture(event.pointerId)) return;
  const [dx, dy] = locked ? [event.movementX, event.movementY] : [event.clientX - lastX, event.clientY - lastY];
  lastX = event.clientX;
  lastY = event.clientY;
  const ratio = canvas.width / canvas.clientWidth;
  if (camera.flat) camera.pan(dx * ratio, dy * ratio);
  else {
    // A mouse turns the head; a finger drags the surroundings, and has less room.
    const turn = finger ? -0.007 : 0.004;
    camera.yaw += dx * turn;
    camera.pitch = Math.min(1.55, Math.max(-1.55, camera.pitch + dy * turn));
  }
  redraw();
};
canvas.addEventListener('wheel', (event) => {
  event.preventDefault();
  foldToolbar();
  const amount = Math.exp(-event.deltaY * (event.deltaMode === 1 ? 0.05 : 0.0015));
  if (camera.flat) {
    const ratio = canvas.width / canvas.clientWidth;
    camera.zoomAt(amount, (event.offsetX - canvas.clientWidth / 2) * ratio, (event.offsetY - canvas.clientHeight / 2) * ratio);
  } else if (!walker) {
    speed = Math.min(1000, Math.max(5, speed * amount));
    showHelp(` (${Math.round(speed)} blocks per second)`);
  }
  redraw();
}, { passive: false });

// The stick and the jump button, for walking on a touchscreen.

function releaseStick(): void {
  Object.assign(stick, { ahead: 0, aside: 0, run: false });
  $('knob').style.translate = '';
  held.delete('Space');
}

$('stick').onpointerdown = $('stick').onpointermove = (event) => {
  const pad = event.currentTarget as HTMLElement;
  if (event.type === 'pointerdown') {
    pad.setPointerCapture(event.pointerId);
    foldToolbar();
  } else if (!pad.hasPointerCapture(event.pointerId)) return;
  const box = pad.getBoundingClientRect();
  const radius = box.width / 2;
  const x = (event.clientX - box.left) / radius - 1;
  const y = (event.clientY - box.top) / radius - 1;
  const length = Math.hypot(x, y);
  const part = length < 0.15 ? 0 : 1 / Math.max(1, length);
  Object.assign(stick, { ahead: -y * part, aside: x * part, run: length > 1.1 });
  $('knob').style.translate = `${x * part * radius}px ${y * part * radius}px`;
  start();
};
$('stick').onpointerup = $('stick').onpointercancel = () => {
  const jumping = held.has('Space');
  releaseStick();
  if (jumping) held.add('Space'); // the other thumb is still there
};
$('jump').onpointerdown = (event) => {
  $('jump').setPointerCapture(event.pointerId);
  hold('Space');
};
$('jump').onpointerup = $('jump').onpointercancel = () => held.delete('Space');
$('on-foot').oncontextmenu = (event) => event.preventDefault(); // what a long press means otherwise

document.body.dataset.state = 'start';

// ---- A city from the web app: it opened this tab and sends the converted city when told that the viewer is ready.
// See MineCity2000.Wasm/web/preview.ts. Both must be on the same site, so this does nothing on a page opened from disk.

if (opener && location.protocol.startsWith('http')) {
  const webApp = opener as Window;
  addEventListener('message', (event) => {
    if (event.source !== webApp || event.origin !== location.origin || event.data?.type !== 'open-city') return;
    if (event.data.file instanceof File) void open(worldsFromFiles([event.data.file]));
  });
  webApp.postMessage({ type: 'viewer-ready' }, location.origin);
}

// The address with "?demo" opens the demo city right away; the web app links to it.
if (location.protocol.startsWith('http') && new URLSearchParams(location.search).has('demo')) void openDemo();
else void demoExists().then((exists) => { $('demo').hidden = !exists; });

// For the browser test in tests/e2e.mjs.
Object.assign(globalThis, { viewer: { camera, renderer, redraw, timings, loadMs: () => loadMs, heightAt, walker: () => walker } });
