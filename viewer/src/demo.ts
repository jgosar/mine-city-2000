// The demo city, which the Pages workflow publishes next to the viewer: the converted test city of this repository.

const DEMO_URL = './demo.zip';

/** Pages opened from disk, and sites without the demo, do not offer it. */
export async function demoExists(): Promise<boolean> {
  if (!location.protocol.startsWith('http')) return false;
  try {
    return (await fetch(DEMO_URL, { method: 'HEAD' })).ok;
  } catch {
    return false;
  }
}

/** Reports the downloaded share in percent, as far as the server tells the size. The file name is the city's name. */
export async function downloadDemo(onProgress: (percent: number) => void, get: typeof fetch = fetch): Promise<File> {
  try {
    const response = await get(DEMO_URL);
    if (!response.ok || !response.body) throw new Error(`the server answered ${response.status}`);
    const total = Number(response.headers.get('Content-Length'));
    const parts: Uint8Array<ArrayBuffer>[] = [];
    let received = 0;
    const reader = response.body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      parts.push(value);
      received += value.length;
      if (total > 0) onProgress(Math.min(100, Math.round(received / total * 100)));
    }
    return new File(parts, 'Demo city.zip', { type: 'application/zip' });
  } catch (e) {
    throw new Error(`The demo city could not be downloaded: ${e instanceof Error ? e.message : e}`);
  }
}
