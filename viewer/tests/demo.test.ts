import assert from 'node:assert/strict';
import { test } from 'node:test';
import { downloadDemo } from '../src/demo.ts';

const answer = (response: Response) => (async () => response) as typeof fetch;
const body = () => new ReadableStream({
  start(controller) {
    controller.enqueue(new Uint8Array([1]));
    controller.enqueue(new Uint8Array([2, 3, 4]));
    controller.close();
  },
});

test('the demo is downloaded whole, with progress', async () => {
  const seen: number[] = [];
  const file = await downloadDemo((p) => seen.push(p), answer(new Response(body(), { headers: { 'Content-Length': '4' } })));
  assert.equal(file.name, 'Demo city.zip');
  assert.deepEqual([...new Uint8Array(await file.arrayBuffer())], [1, 2, 3, 4]);
  assert.deepEqual(seen, [25, 100]);
});

test('without a known size there is no progress, but a file', async () => {
  const file = await downloadDemo(() => assert.fail('no percentage is known'), answer(new Response(body())));
  assert.equal(file.size, 4);
});

test('a missing demo is explained', async () => {
  await assert.rejects(downloadDemo(() => {}, answer(new Response('', { status: 404 }))), /demo city could not be downloaded.*404/);
});
