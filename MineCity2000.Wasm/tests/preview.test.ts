import assert from 'node:assert/strict';
import { test } from 'node:test';
import { previewCity } from '../web/preview.ts';

const origin = 'https://example.org';

function fakeHost(viewer: object | null) {
  const listeners: ((event: object) => Promise<void>)[] = [];
  const host = {
    location: { origin },
    open: () => viewer,
    addEventListener: (_: string, listener: (event: object) => Promise<void>) => { listeners.push(listener); },
  };
  return { host: host as unknown as Window, tell: async (event: object) => { for (const l of listeners) await l(event); } };
}

test('the viewer gets the city each time it says that it is ready', async () => {
  const sent: unknown[][] = [];
  const viewer = { postMessage: (...args: unknown[]) => sent.push(args) };
  const { host, tell } = fakeHost(viewer);
  const file = new File(['zip'], 'city.zip');
  assert.equal(previewCity(Promise.resolve(file), host), true);
  assert.equal(sent.length, 0);
  await tell({ source: viewer, origin, data: { type: 'viewer-ready' } });
  await tell({ source: viewer, origin, data: { type: 'viewer-ready' } });
  assert.deepEqual(sent, [[{ type: 'open-city', file }, origin], [{ type: 'open-city', file }, origin]]);
});

test('nobody else gets the city', async () => {
  const sent: unknown[] = [];
  const viewer = { postMessage: (m: unknown) => sent.push(m) };
  const { host, tell } = fakeHost(viewer);
  previewCity(Promise.resolve(new File([], 'city.zip')), host);
  await tell({ source: {}, origin, data: { type: 'viewer-ready' } });
  await tell({ source: viewer, origin: 'https://elsewhere.org', data: { type: 'viewer-ready' } });
  await tell({ source: viewer, origin, data: null });
  assert.equal(sent.length, 0);
});

test('a blocked tab is reported', () => {
  assert.equal(previewCity(Promise.resolve(new File([], 'city.zip')), fakeHost(null).host), false);
});
