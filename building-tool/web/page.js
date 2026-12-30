// The page of the building tool. It runs as it is, without a build step.

/**
 * @typedef {{ key: string, name: string, id: number, size: number, count: number, priority: number, buildable: boolean, inTestCity: boolean,
 *   sprite: boolean, model: number | null, sketch: number | null, world: { folder: string, changed: number } | null }} Building
 */

const $ = (/** @type {string} */ id) => /** @type {any} */ (document.getElementById(id));

/** @type {Building[]} */
let buildings = [];
/** @type {Map<string, HTMLElement>} */
const cards = new Map();

/** Creates an element with the given properties and children. */
function element(tag, properties = {}, ...children) {
  const e = Object.assign(document.createElement(tag), properties);
  e.append(...children);
  return e;
}

const time = (/** @type {number} */ ms) => new Date(ms).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
const status = (/** @type {Building} */ b) => (!b.buildable ? 'nothing to build' : b.model ? 'done' : 'missing');

/** The date in the address makes the browser load the picture again when the file has changed. */
function picture(kind, building, changed, caption) {
  const image = element('img', { loading: 'lazy', alt: `${building.name}, ${caption}`, src: `picture/${kind}/${building.key}?${changed}` });
  // SimCity's pictures have one pixel per block, the drawn models three.
  image.addEventListener('load', () => { image.width = image.naturalWidth * (kind === 'sprite' ? 3 : 1) * image.closest('[data-zoom]').dataset.zoom; });
  image.addEventListener('error', () => image.replaceWith(element('span', { className: 'none', textContent: 'picture failed' })));
  return element('figure', { className: kind }, image, element('figcaption', { textContent: caption }));
}

const noPicture = (text, caption) => element('figure', {}, element('span', { className: 'none', textContent: text }), element('figcaption', { textContent: caption }));

/** Shows the dialog and waits for an answer; without "no" it only has a button to close it. */
function ask({ title, text, yes, no = '', pictures = [], command = '' }) {
  const dialog = $('dialog');
  $('dialog-title').textContent = title;
  $('dialog-text').textContent = text;
  $('dialog-pictures').replaceChildren(...pictures);
  $('dialog-pictures').dataset.zoom = 1;
  $('dialog-command').textContent = command;
  $('dialog-command').hidden = command === '';
  $('dialog-yes').textContent = yes;
  $('dialog-no').textContent = no;
  $('dialog-no').hidden = no === '';
  dialog.returnValue = '';
  dialog.showModal();
  return new Promise((resolve) => dialog.addEventListener('close', () => resolve(dialog.returnValue === 'yes'), { once: true }));
}
$('dialog-yes').addEventListener('click', () => $('dialog').close('yes'));
$('dialog-no').addEventListener('click', () => $('dialog').close(''));

/** Runs an action on the server. Returns null if it was refused, after telling the user why. */
async function run(action, building, confirmed = false) {
  let response;
  let answer;
  try {
    response = await fetch(`api/${action}/${building.key}${confirmed ? '?confirmed' : ''}`, { method: 'POST' });
    answer = await response.json();
  } catch {
    await ask({ title: 'No answer', text: 'The building tool is not running any more. Start it again with “npm start”.', yes: 'Close' });
    return null;
  }
  if (response.ok) {
    update(answer.building);
    return answer.result;
  }
  const title = `${building.key} ${building.name}`;
  if (!answer.confirm) {
    await ask({ title, text: answer.error, yes: 'Close' });
    return null;
  }
  return await ask({ title, text: answer.error, yes: 'Start over', no: 'Keep it' }) ? run(action, building, true) : null;
}

async function createSketch(building) {
  const result = await run('sketch', building);
  if (result) await ask({ title: `Sketch of ${building.name}`, text: `Saved as ${result.file}. Draw the clean top, front and right views into the empty frames: one pixel is one block.`, yes: 'Close' });
}

async function createWorld(building) {
  const hadModel = building.model !== null;
  const result = await run('world', building);
  if (!result) return;
  await ask({
    title: `${building.key} ${building.name}`,
    text: `The world is ready in ${result.folder}${hadModel ? ', with the building in it' : ', without any building yet'}. In Minecraft it is called “${building.key} ${building.name}”. When you are finished, save and quit there, then come back and choose “Copy to buildings”.`,
    yes: 'Close',
  });
}

async function importWorld(building) {
  const comparison = await run('compare', building);
  if (!comparison) return;
  const { differences, isNew, changed } = comparison;
  if (isNew && differences === 0) {
    await ask({ title: `${building.key} ${building.name}`, text: 'Nothing has been built in this world yet. If you have built something, save and quit in Minecraft first.', yes: 'Close' });
    return;
  }
  const blocks = `${differences.toLocaleString()} ${differences === 1 ? 'block' : 'blocks'}`;
  const pictures = [
    ...(building.sprite ? [picture('sprite', building, 0, 'SimCity 2000')] : []),
    building.model ? picture('model', building, building.model, 'In the project now') : noPicture('no model', 'In the project now'),
    picture('world', building, changed, 'Your world'),
  ];
  const agreed = await ask({
    title: `Copy ${building.key} ${building.name} to buildings?`,
    text: `The world was last saved ${time(changed)}. If it is still open in Minecraft or MCEdit, save and quit first, or the latest changes will be missing. ${
      isNew ? `${blocks} were built or removed.` : differences ? `${blocks} differ from the model in the project, which will be replaced.` : 'All blocks are the same as in the project.'}`,
    yes: 'Copy to buildings', no: 'Cancel', pictures,
  });
  if (!agreed || !await run('import', building)) return;
  await ask({
    title: `${building.name} is in the project`,
    text: `Commit buildings/${building.key}.mca together with its picture, building-tool/tests/renders/${building.key}.png.${
      building.inTestCity && (isNew || differences) ? ' This building occurs in the test city, so the converter’s golden tests will fail until their worlds are created again. In PowerShell, in the project’s folder:' : ''}`,
    command: building.inTestCity && (isNew || differences) ? '$env:MC2K_UPDATE_BASELINE=1; dotnet test MineCity2000.Tests --filter Category=Golden; Remove-Item Env:MC2K_UPDATE_BASELINE' : '',
    yes: 'Close',
  });
}

function button(text, action, building, enabled = true) {
  const b = element('button', { type: 'button', textContent: text, disabled: !enabled });
  b.addEventListener('click', async () => {
    b.disabled = true;
    try { await action(building); } finally { b.disabled = !enabled; }
  });
  return b;
}

function card(building) {
  const { key, name, size, count, buildable, model, sketch, world } = building;
  const state = status(building);
  const pictures = element('div', { className: 'pictures' },
    building.sprite ? picture('sprite', building, 0, 'SimCity 2000') : noPicture('no picture', 'SimCity 2000'),
    model ? picture('model', building, model, 'Model') : noPicture('no model', 'Model'));
  pictures.dataset.zoom = String(size > 2 ? 1 / 3 : 2 / 3); // whole pixels for SimCity's pictures
  const notes = element('p', { className: 'notes' });
  if (sketch) notes.append(element('a', { href: `picture/sketch/${key}?${sketch}`, target: '_blank', textContent: 'Sketch' }), ` from ${time(sketch)}`, element('br'));
  if (world) notes.append(`World changed ${time(world.changed)}`);

  const result = element('article', {},
    element('h2', {}, element('span', { className: 'id', textContent: key }), ` ${name}`),
    element('p', { className: 'facts' }, element('span', { className: `status ${buildable ? state : ''}`, textContent: state }), ` ${size}×${size} · ${count.toLocaleString()} in cities`),
    pictures);
  if (buildable) {
    result.append(notes, element('div', { className: 'buttons' },
      button(sketch ? 'New sketch' : 'Create sketch', createSketch, building, building.sprite),
      button(world ? 'Start world over' : model ? 'Open in world' : 'Create world', createWorld, building),
      ...(world ? [button('Copy to buildings', importWorld, building)] : [])));
  }
  return result;
}

/** Replaces one building's card after something about it has changed. */
function update(building) {
  buildings = buildings.map((b) => (b.key === building.key ? building : b));
  const fresh = card(building);
  cards.get(building.key)?.replaceWith(fresh);
  cards.set(building.key, fresh);
  summarise();
}

function summarise() {
  const all = buildings.filter((b) => b.buildable);
  const done = all.filter((b) => b.model).length;
  $('summary').textContent = `${done} of ${all.length} models are done, ${all.length - done} are missing.`;
}

function show() {
  const filter = $('filter').value;
  const search = $('search').value.trim().toLowerCase();
  const matches = (/** @type {Building} */ b) => (filter === 'all' || filter === status(b) || (filter === 'world' && b.world))
    && (search === '' || b.name.toLowerCase().includes(search) || b.key === search || String(b.id) === search);
  const byPriority = $('sort').value === 'priority';
  const list = buildings.filter(matches);
  if (byPriority) list.sort((a, b) => b.priority - a.priority);
  $('hint').hidden = !byPriority;
  $('list').replaceChildren(...(list.length ? list.map((b) => /** @type {HTMLElement} */ (cards.get(b.key))) : [element('p', { textContent: 'No building matches.' })]));
}

async function load() {
  const answer = await (await fetch('api/buildings')).json();
  buildings = answer.buildings;
  for (const b of buildings) cards.set(b.key, card(b));
  const warnings = [];
  if (!answer.simcity) warnings.push('SimCity 2000 was not found, so there are no original pictures and no sketches. Set SIMCITY2000_DIR to its folder and start the tool again.');
  if (!answer.saves) warnings.push('Minecraft’s saves folder was not found, so no worlds can be created. Set MINECRAFT_SAVES_DIR to it and start the tool again.');
  $('warnings').textContent = warnings.join(' ');
  $('warnings').hidden = warnings.length === 0;
  summarise();
  show();
}

$('controls').addEventListener('submit', (/** @type {Event} */ event) => event.preventDefault());
for (const id of ['filter', 'sort', 'search']) $(id).addEventListener('input', show);
load().catch((error) => { $('summary').textContent = `The list could not be loaded: ${error.message}`; });
