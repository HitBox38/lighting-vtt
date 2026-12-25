import { Assets, DOMAdapter } from "pixi.js";

/** Room for about 16 maps of 4 MB. The oldest files go first. */
const MAX_BYTES = 64 * 1024 * 1024;

const files = new Map<string, Blob>();

/**
 * Keeps the compressed file of each image Pixi downloads. A scene whose decoded images were
 * unloaded then opens again without the network, whatever cache headers the image host sends.
 */
async function fetchImage(input: RequestInfo | URL, options?: RequestInit) {
  const url = String(input);
  let file = files.get(url);
  if (!file) {
    const response = await fetch(input, options);
    if (!response.ok) return response;
    file = await response.blob();
  }
  // Last in the map is most recently used.
  files.delete(url);
  files.set(url, file);
  let bytes = 0;
  for (const kept of files.values()) bytes += kept.size;
  for (const [oldest, { size }] of files) {
    if (bytes <= MAX_BYTES) break;
    files.delete(oldest);
    bytes -= size;
  }
  return new Response(file);
}

DOMAdapter.set({ ...DOMAdapter.get(), fetch: fetchImage });
// Pixi's image workers fetch on their own. Browsers also decode off the main thread without them.
void Assets.setPreferences({ preferWorkers: false });
