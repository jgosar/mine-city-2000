// @ts-check
// Opens dist/viewer.html from disk in headless Chrome, loads a city and checks all three views.
// Usage: node tests/e2e.mjs. Env: CHROME (browser), WORLD (zip or folder, default the golden test city),
// PAGE (URL to test instead of the file, for example of a web server), JAR (minecraft.jar for textures, optional), OUT (folder for screenshots, default a temp folder), GPU=0 (software rendering).
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const page = path.join(root, 'dist/viewer.html');
const world = path.resolve(process.env.WORLD ?? path.join(root, '../MineCity2000.Tests/Fixtures/baseline/default.zip'));
/** For the drop test: Chrome refuses dropped folders from some places, but never a zip. */
const golden = path.join(root, '../MineCity2000.Tests/Fixtures/baseline/default.zip');
const jar = process.env.JAR ? path.resolve(process.env.JAR) : null;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mc2k-viewer-'));
const out = path.resolve(process.env.OUT ?? path.join(tmp, 'out'));
fs.mkdirSync(out, { recursive: true });

const sleep = (/** @type {number} */ ms) => new Promise((r) => setTimeout(r, ms));
const assert = (/** @type {unknown} */ ok, /** @type {string} */ what) => { if (!ok) throw new Error(`FAILED: ${what}`); };

function findChrome() {
  const places = [
    process.env.CHROME ?? '',
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/usr/bin/google-chrome', '/usr/bin/chromium',
  ];
  const found = places.find((p) => p && fs.existsSync(p));
  if (!found) throw new Error('No Chrome found: set CHROME');
  return found;
}

const profile = path.join(tmp, 'profile');
const gpu = process.env.GPU === '0' ? ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] : ['--ignore-gpu-blocklist'];
const chrome = spawn(findChrome(), ['--headless=new', ...gpu, '--no-first-run', '--window-size=1600,900', '--remote-debugging-port=0', `--user-data-dir=${profile}`, 'about:blank'], { stdio: 'ignore' });
/** @type {string[]} */ const problems = [];

try {
  let port = 0;
  for (let i = 0; i < 200 && !port; i++) {
    await sleep(100);
    try { port = Number(fs.readFileSync(path.join(profile, 'DevToolsActivePort'), 'utf8').split('\n')[0]); } catch { /* not yet */ }
  }
  assert(port, 'Chrome did not start');
  const target = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find((/** @type {any} */ t) => t.type === 'page');
  const socket = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = reject; });
  const pending = new Map();
  let id = 0;
  socket.onmessage = ({ data }) => {
    const m = JSON.parse(String(data));
    if (m.id) pending.get(m.id)?.(m);
    else if (m.method === 'Runtime.exceptionThrown') problems.push(m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text);
    else if (m.method === 'Log.entryAdded' && m.params.entry.level !== 'info') problems.push(m.params.entry.text);
  };
  /** @returns {Promise<any>} */
  const send = (/** @type {string} */ method, params = {}) => new Promise((resolve, reject) => {
    const n = ++id;
    const timer = setTimeout(() => reject(new Error(`FAILED: no answer to ${method}`)), 60_000);
    pending.set(n, (/** @type {any} */ m) => { clearTimeout(timer); pending.delete(n); m.error ? reject(new Error(m.error.message)) : resolve(m.result); });
    socket.send(JSON.stringify({ id: n, method, params }));
  });
  const evaluate = async (/** @type {string} */ expression) => {
    const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
    return r.result.value;
  };
  const waitFor = async (/** @type {string} */ expression, /** @type {string} */ what, seconds = 120) => {
    for (let i = 0; i < seconds * 10; i++) { if (await evaluate(expression)) return; await sleep(100); }
    throw new Error(`FAILED: timeout waiting for ${what}`);
  };
  const choose = async (/** @type {string} */ input, /** @type {string[]} */ files) => {
    const { root: doc } = await send('DOM.getDocument');
    const { nodeId } = await send('DOM.querySelector', { nodeId: doc.nodeId, selector: `#${input}` });
    await send('DOM.setFileInputFiles', { files, nodeId });
  };
  const frames = (n = 3) => evaluate(`new Promise((r) => { let n = ${n}; const f = () => (n-- ? (viewer.redraw(), requestAnimationFrame(f)) : r(true)); f(); })`);
  const shot = async (/** @type {string} */ name) => {
    await frames(12);
    const { data } = await send('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(path.join(out, `${name}.png`), Buffer.from(data, 'base64'));
  };
  /** Draws a frame and reads it back: the share of pixels that are not sky, and the time for a finished frame. */
  const measure = () => evaluate(`(() => {
    const { renderer: r, camera } = viewer; const gl = r.gl; const px = new Uint8Array(4);
    const finish = () => gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
    for (let i = 0; i < 12; i++) r.draw(camera);
    finish();
    const n = 20, t = performance.now(); let s;
    for (let i = 0; i < n; i++) { s = r.draw(camera); finish(); }
    const ms = (performance.now() - t) / n;
    const w = gl.drawingBufferWidth, h = gl.drawingBufferHeight, all = new Uint8Array(w * h * 4);
    r.draw(camera); gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, all);
    let drawn = 0; for (let i = 0; i < all.length; i += 4) if (Math.abs(all[i] - 140) + Math.abs(all[i + 1] - 184) + Math.abs(all[i + 2] - 255) > 6) drawn++;
    return { ms: +ms.toFixed(1), quads: s.quads, draws: s.draws, levels: s.levels.join('/'), covered: +(drawn / (w * h)).toFixed(3), size: w + 'x' + h };
  })()`);

  await send('Runtime.enable'); await send('Log.enable'); await send('DOM.enable'); await send('Page.enable');
  await send('Page.navigate', { url: process.env.PAGE ?? pathToFileURL(page).href });
  await waitFor(`document.body?.dataset.state === 'start'`, 'the page');
  console.log('gpu:', await evaluate(`(() => { const gl = viewer.renderer.gl; return gl.getParameter(gl.getExtension('WEBGL_debug_renderer_info')?.UNMASKED_RENDERER_WEBGL ?? gl.RENDERER); })()`));
  await shot('0-start');
  if (!process.env.PAGE) assert(await evaluate(`document.getElementById('demo').hidden`), 'the demo is offered on a page opened from disk');

  const errorText = `document.getElementById('error').hidden ? '' : document.getElementById('error').textContent`;
  fs.mkdirSync(path.join(tmp, 'wrong'));
  fs.writeFileSync(path.join(tmp, 'wrong/notes.txt'), 'nothing');
  await choose('folder-input', [path.join(tmp, 'wrong')]);
  await waitFor(`(${errorText}).includes('No Minecraft world')`, 'the wrong folder message', 10);
  const dialogOpen = `document.getElementById('pack-dialog').open`;
  await evaluate(`document.getElementById('textured').click()`);
  assert(await evaluate(`${dialogOpen} && !document.getElementById('textured').checked`), 'the Textures box does not explain what is needed');
  await choose('pack-input', [path.join(tmp, 'wrong/notes.txt')]);
  await waitFor(`!document.getElementById('pack-error').hidden && document.getElementById('pack-error').textContent.includes('not a zip')`, 'the wrong jar message', 10);
  await shot('0-textures');
  await evaluate(`document.getElementById('pack-cancel').click()`);
  assert(!(await evaluate(dialogOpen)), 'Cancel does not close the explanation');
  console.log('ok  wrong files are refused');

  if (jar) {
    await evaluate(`document.getElementById('pick-pack').click()`);
    await choose('pack-input', [jar]);
    await waitFor(`document.getElementById('textured').checked`, 'the textures', 20);
    assert(!(await evaluate(dialogOpen)), 'the explanation stays open after the textures are loaded');
    await sleep(500);
    await send('Page.reload');
    await sleep(500);
    await waitFor(`document.body?.dataset.state === 'start' && document.getElementById('textured').checked`, 'the remembered textures', 20);
    console.log('ok  textures load and are remembered');
  }

  await evaluate(`document.getElementById('error').hidden = true`); // left over from the wrong files
  await choose(fs.statSync(world).isDirectory() ? 'folder-input' : 'zip-input', [world]);
  await waitFor(`document.body.dataset.state !== 'start' || (${errorText})`, 'the city to open', 30);
  assert(!(await evaluate(errorText)), `error: ${await evaluate(errorText)}`);
  await waitFor(`document.body.dataset.state === 'loaded'`, 'the city to load', 180);
  assert(await evaluate(`document.getElementById('status').hidden`), `status: ${await evaluate(`document.getElementById('status').textContent`)}`);
  const timings = await evaluate('viewer.timings');
  const sum = (/** @type {string} */ k) => timings.reduce((/** @type {number} */ a, /** @type {any} */ t) => a + t[k], 0);
  console.log(`ok  loaded in ${await evaluate('viewer.loadMs()')} ms; summed over ${timings.length} regions:`, Object.fromEntries(Object.keys(timings[0]).map((k) => [k, sum(k)])));
  console.log('    quad memory MB', await evaluate('viewer.renderer.memory / 1048576'));

  /** @type {[string, string, string, number][]} name, view, extra set-up, least covered share */
  const scenes = [
    ['1-isometric', 'isometric', '', 0.3],
    ['2-top', 'top', 'c.zoom = c.height / 2100; c.target = [1024, 40, 1024];', 0.4],
    ['3-3d-whole', '3d', 'c.position = [2150, 700, 2150]; c.yaw = -Math.PI / 4; c.pitch = 0.5;', 0.25],
    ['4-3d-street', '3d', 'const x = +(globalThis.SX ?? 1000), z = +(globalThis.SZ ?? 1000); c.position = [x, viewer.heightAt(x, z) + 25, z]; c.yaw = -Math.PI / 4; c.pitch = 0.3;', 0.3],
    ['5-isometric-close', 'isometric', 'c.target = [1000, viewer.heightAt(1000, 1000), 1000]; c.zoom = 6;', 0.9],
  ];
  for (const [name, view, setup, least] of scenes) {
    await evaluate(`document.querySelector('[data-view="${view}"]').click(); { const c = viewer.camera; ${setup} } viewer.redraw(); 1`);
    await shot(name);
    const m = await measure();
    console.log(`    ${name}:`, JSON.stringify(m));
    assert(m.covered >= least, `${name} shows too little of the city`);
  }
  // A still camera must give a still picture, at every zoom and on a large screen, where the most is visible.
  await send('Emulation.setDeviceMetricsOverride', { width: 2560, height: 1400, deviceScaleFactor: 1, mobile: false });
  await frames(3);
  const unsteady = await evaluate(`(() => {
    const { renderer: r, camera: c } = viewer; const bad = []; const saved = { view: c.view, zoom: c.zoom, turn: c.turn, target: [...c.target] };
    const check = (name) => {
      const seen = new Set();
      for (let i = 0; i < 6; i++) { const f = r.draw(c); seen.add(f.levels.join('/') + ' ' + f.quads); }
      if (seen.size > 1) bad.push(name + ': ' + [...seen].join(' <> '));
    };
    for (const view of ['isometric', 'top']) for (let zoom = 0.3; zoom < 6; zoom *= 1.15) {
      Object.assign(c, { view, zoom, turn: 0, target: [1024, 40, 1024] });
      check(view + ' ' + zoom.toFixed(2));
    }
    for (let h = 100; h < 1500; h += 200) { Object.assign(c, { view: '3d', position: [1700, h, 1700], yaw: -Math.PI / 4, pitch: 0.6 }); check('3d from ' + h); }
    Object.assign(c, saved);
    return bad;
  })()`);
  await send('Emulation.clearDeviceMetricsOverride');
  await waitFor(`innerWidth < 2000 && viewer.camera.width === Math.round(document.getElementById('canvas').clientWidth * Math.min(devicePixelRatio, 2))`, 'the normal window size', 10);
  assert(unsteady.length === 0, `the detail keeps changing while the camera is still:\n${unsteady.join('\n')}`);
  console.log('ok  a still camera gives a still picture');

  const state = () => evaluate('({ view: viewer.camera.view, zoom: viewer.camera.zoom, target: viewer.camera.target, turn: viewer.camera.turn, position: viewer.camera.position, yaw: viewer.camera.yaw, ratio: viewer.renderer.gl.canvas.width / viewer.renderer.gl.canvas.clientWidth })');
  const key = async (/** @type {string} */ code, /** @type {string} */ k, hold = 0) => {
    await send('Input.dispatchKeyEvent', { type: 'keyDown', code, key: k });
    await sleep(hold);
    await send('Input.dispatchKeyEvent', { type: 'keyUp', code, key: k });
  };
  const drag = async () => {
    await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: 700, y: 400, button: 'left', clickCount: 1 });
    for (let i = 1; i <= 5; i++) await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 700 + 20 * i, y: 400, button: 'left', buttons: 1 });
    await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: 800, y: 400, button: 'left', clickCount: 1 });
  };
  const before = await state();
  await drag();
  const dragged = await state();
  assert(Math.abs(Math.hypot(dragged.target[0] - before.target[0], dragged.target[2] - before.target[2]) * before.zoom / before.ratio - 100) < 1, `dragging does not follow the mouse: ${JSON.stringify([before, dragged])}`);
  await send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: 700, y: 400, deltaX: 0, deltaY: -200 });
  await sleep(200);
  assert((await state()).zoom > before.zoom, 'the wheel does not zoom in');
  await key('KeyQ', 'q');
  assert((await state()).turn === 1, 'Q does not rotate');
  await key('Digit1', '1');
  const flying = await state();
  assert(flying.view === '3d', 'key 1 does not switch to 3D');
  await key('KeyW', 'w', 400);
  assert(JSON.stringify((await state()).position) !== JSON.stringify(flying.position), 'W does not fly');
  await drag();
  assert((await state()).yaw !== flying.yaw, 'dragging does not turn the camera');
  // On foot, in front of a house: down to the ground, a jump, a walk, and back into the air.
  await evaluate('Object.assign(viewer.camera, { view: "3d", position: [60.5, 75, 16.5], yaw: 0, pitch: 0.1 }); 1');
  const onFoot = () => evaluate('(() => { const w = viewer.walker(); return w && { x: w.x, y: w.y, z: w.z, ground: w.onGround, eye: viewer.camera.position[1] }; })()');
  await key('KeyG', 'g');
  await waitFor('viewer.walker() !== null', 'walking to start', 10);
  const standing = await onFoot();
  assert(standing.ground && standing.y > 60 && standing.y < 75 && Math.abs(standing.eye - standing.y - 1.62) < 0.01, `not standing: ${JSON.stringify(standing)}`);
  await send('Input.dispatchKeyEvent', { type: 'keyDown', code: 'Space', key: ' ' });
  await waitFor(`viewer.walker().y > ${standing.y} + 0.5`, 'the jump', 5);
  await send('Input.dispatchKeyEvent', { type: 'keyUp', code: 'Space', key: ' ' });
  await waitFor(`viewer.walker().onGround && Math.abs(viewer.walker().y - ${standing.y}) < 0.01`, 'the landing', 5);
  await key('KeyW', 'w', 700);
  const walked = await onFoot();
  assert(walked.z < standing.z - 1, `W does not walk: ${JSON.stringify(walked)}`);
  await shot('walk');
  await key('KeyG', 'g');
  assert((await onFoot()) === null, 'G does not end walking');
  // From high above, to the place in the middle of the screen; another view ends it.
  await evaluate('Object.assign(viewer.camera, { position: [1300, 500, 1300], yaw: -Math.PI / 4, pitch: 0.8 }); document.getElementById("walk").click()');
  await waitFor('viewer.walker() !== null', 'walking from high above', 10);
  const landed = await onFoot();
  assert(landed.y < 250 && Math.hypot(landed.x - 1300, landed.z - 1300) > 100, `landed in the wrong place: ${JSON.stringify(landed)}`);
  await shot('walk-landed');
  await key('Digit2', '2');
  assert((await onFoot()) === null, 'another view does not end walking');
  await key('Digit1', '1');
  console.log('ok  walking and jumping');

  await evaluate('Object.assign(viewer.camera, { view: "isometric", turn: 0, zoom: 2, target: [900, viewer.heightAt(900, 900), 900] }); 1');
  await key('Digit3', '3');
  const top = await state();
  await key('Digit2', '2');
  const back = await state();
  assert(top.view === 'top' && back.view === 'isometric', 'keys 2 and 3 do not switch views');
  assert(Math.hypot(back.target[0] - 900, back.target[2] - 900) < 60 && back.zoom === 2, `switching views loses the place: ${JSON.stringify(back)}`);
  console.log('ok  mouse, keys and view switching');

  // Extra scenes for a closer look: SCENES is a JSON list of [name, view, set-up code].
  for (const [name, view, setup] of JSON.parse(process.env.SCENES ?? '[]')) {
    await evaluate(`document.querySelector('[data-view="${view}"]').click(); { const c = viewer.camera; ${setup} } viewer.redraw(); 1`);
    await shot(name);
    console.log(`    ${name}:`, JSON.stringify(await measure()));
  }

  // A phone: gestures on the city, and the stick and button on foot.
  await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  await send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
  await frames(3); // the canvas follows the window with the next picture
  await waitFor(`viewer.camera.width === 780`, 'the phone size', 10);
  /** Moves fingers in steps. @param {number[][]} fingers from x, from y, to x, to y */
  const swipe = async (fingers, hold = 0) => {
    const at = (/** @type {number} */ t) => fingers.map(([x, y, tx, ty], id) => ({ x: x + (tx - x) * t, y: y + (ty - y) * t, id }));
    await send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: at(0) });
    for (let i = 1; i <= 10; i++) { await send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: at(i / 10) }); await sleep(16); }
    await sleep(hold);
    await send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  };
  await evaluate('Object.assign(viewer.camera, { view: "isometric", turn: 0, zoom: 1, target: [900, 60, 900] }); 1');
  const touched = await state();
  await swipe([[200, 400, 200, 500]], 200);
  const pulled = await state();
  assert(pulled.target[0] < touched.target[0] - 50 && pulled.target[2] < touched.target[2] - 50, `a finger does not move the city: ${JSON.stringify(pulled)}`);
  await swipe([[170, 400, 100, 400], [230, 400, 300, 400]], 200);
  assert((await state()).zoom > 2.5, 'pinching does not zoom');
  await swipe([[120, 400, 195, 325], [270, 400, 195, 475]], 200);
  assert((await state()).turn !== 0, 'twisting does not rotate');
  await shot('touch-isometric');
  const middle = (/** @type {string} */ id) => evaluate(`(() => { const b = document.getElementById('${id}').getBoundingClientRect(); return [b.x + b.width / 2, b.y + b.height / 2]; })()`);
  // Chrome allows it for the active window only.
  await send('Page.bringToFront');
  await send('Emulation.setFocusEmulationEnabled', { enabled: true });
  const tap = async (/** @type {string} */ id) => {
    const [x, y] = await middle(id);
    await send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
    await send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  };
  const shown = () => evaluate(`['bar', 'unfold'].filter((id) => document.getElementById(id).checkVisibility()).join()`);
  const fullScreen = async () => {
    await tap('full-screen');
    await sleep(1000);
    return evaluate(`[document.fullscreenElement === document.documentElement, document.getElementById('full-screen').getAttribute('aria-pressed') === 'true', document.getElementById('bar').checkVisibility()].join()`);
  };
  assert((await fullScreen()) === 'true,true,true', 'the page does not fill the screen');
  assert((await shown()) === 'bar', 'the toolbar hides before the city is touched');
  await shot('touch-full-screen');
  await swipe([[200, 400, 200, 450]]);
  assert((await shown()) === 'unfold', 'the toolbar stays in full screen');
  await shot('touch-full-screen-folded');
  await tap('unfold');
  await waitFor(`document.getElementById('bar').checkVisibility()`, 'the toolbar to come back', 5);
  assert((await shown()) === 'bar', 'the small button stays next to the toolbar');
  assert((await fullScreen()) === 'false,false,true', 'the full screen does not end');
  await swipe([[200, 400, 200, 350]]);
  assert((await shown()) === 'bar', 'the toolbar hides without full screen');
  await evaluate(`document.querySelector('[data-view="3d"]').click()`);
  const level = await evaluate('viewer.camera.pitch');
  await swipe([[150, 400, 150, 300], [250, 400, 250, 300]], 200);
  assert((await evaluate('viewer.camera.pitch')) !== level, 'two fingers do not tilt');
  await shot('touch-3d');
  await evaluate('Object.assign(viewer.camera, { view: "3d", position: [60.5, 75, 16.5], yaw: 0, pitch: 0.1 }); document.getElementById("walk").click()');
  await waitFor('viewer.walker() !== null', 'walking on the phone', 10);
  const [padX, padY] = await middle('stick');
  const first = await onFoot();
  await swipe([[padX, padY, padX, padY - 50]], 600);
  const strolled = await onFoot();
  assert(strolled.z < first.z - 1, `the stick does not walk: ${JSON.stringify([first, strolled])}`);
  await sleep(300);
  assert(Math.abs((await onFoot()).z - strolled.z) < 0.5, 'the walk goes on without the stick');
  await swipe([[200, 300, 260, 300]]);
  assert((await state()).yaw < -0.2, 'a finger does not drag the surroundings along');
  const [jumpX, jumpY] = await middle('jump');
  const onGround = await onFoot();
  await send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: jumpX, y: jumpY, id: 0 }] });
  await waitFor(`viewer.walker().y > ${onGround.y} + 0.5`, 'the jump button', 5);
  await shot('touch-walk');
  await send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await evaluate(`document.getElementById('walk').click()`);
  await send('Emulation.setTouchEmulationEnabled', { enabled: false });
  await send('Emulation.clearDeviceMetricsOverride');
  await waitFor('viewer.camera.width > 1000', 'the normal window size', 10);
  console.log('ok  touchscreen');

  await evaluate(`document.getElementById('surroundings').click()`);
  await waitFor(`document.getElementById('status').hidden`, 'the surroundings', 60);
  await evaluate(`document.querySelector('[data-view="isometric"]').click(); { const c = viewer.camera; c.target = [1024, 40, 1024]; c.zoom = 0.4; } viewer.redraw(); 1`);
  await shot('6-surroundings');
  console.log('ok  surroundings');

  await evaluate(`document.getElementById('open-other').click()`);
  await waitFor(`document.body.dataset.state === 'start' && !document.getElementById('start').hidden`, 'the start page', 5);
  const drop = { x: 700, y: 200, data: { items: [], files: [golden], dragOperationsMask: 1 } };
  for (const type of ['dragEnter', 'dragOver', 'drop']) await send('Input.dispatchDragEvent', { type, ...drop });
  await waitFor(`document.body.dataset.state !== 'start' || (${errorText})`, 'the dropped city', 20);
  assert(!(await evaluate(errorText)), `dropping: ${await evaluate(errorText)}`);
  await waitFor(`viewer.renderer.memory > 0`, 'the dropped city to appear', 60);
  console.log('ok  drag and drop');

  assert((await evaluate('viewer.renderer.gl.getError()')) === 0, 'WebGL reported an error');
  assert(problems.length === 0, `the page logged problems:\n${problems.join('\n')}`);
  console.log(`PASS (screenshots in ${out})`);
} catch (e) {
  console.error(e instanceof Error ? e.message : e, problems.slice(0, 5).join('\n'));
  process.exitCode = 1;
} finally {
  chrome.kill();
  await sleep(500);
  if (process.env.OUT) fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  process.exit();
}
