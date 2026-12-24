// Hands a converted city to the 3D viewer (the viewer folder of this repository), which the Pages workflow publishes
// under viewer/ on the same site. The viewer opens in its own tab, says that it is ready, and gets the zip by message;
// see "A city from the web app" in viewer/src/main.ts. Nothing is downloaded or uploaded.

export const VIEWER_URL = './viewer/index.html';
/** The viewer downloads the demo city itself; see viewer/src/demo.ts. */
export const DEMO_VIEWER_URL = `${VIEWER_URL}?demo`;
const DEMO_CITY_URL = './viewer/demo.zip';

/** The page may also be served without the viewer, for example by `dotnet run`. */
export const viewerExists = () => exists(VIEWER_URL);
export const demoExists = () => exists(DEMO_CITY_URL);

async function exists(url: string): Promise<boolean> {
  try {
    return (await fetch(url, { method: 'HEAD' })).ok;
  } catch {
    return false;
  }
}

type Host = Pick<Window, 'open' | 'addEventListener'> & { location: Pick<Location, 'origin'> };

/**
 * Opens the viewer and gives it the city, again after each reload of its tab. Call it directly from a click, or the
 * browser blocks the new tab; the result is false in that case.
 */
export function previewCity(zip: Promise<File>, host: Host = window): boolean {
  zip.catch(() => {}); // reported by whoever made it; the viewer then just shows its start page
  const viewer = host.open(VIEWER_URL, '_blank');
  if (!viewer) return false;
  host.addEventListener('message', async (event) => {
    if (event.source !== viewer || event.origin !== host.location.origin || event.data?.type !== 'viewer-ready') return;
    viewer.postMessage({ type: 'open-city', file: await zip }, host.location.origin);
  });
  return true;
}
