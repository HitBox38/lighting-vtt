import assert from "node:assert/strict";
import { Assets, BrowserAdapter, DOMAdapter, loadTextures, type Texture } from "pixi.js";

// Separate process: Pixi's real loader downloads through the kept files, with a fake network and decoder.
DOMAdapter.set({ ...BrowserAdapter, getBaseUrl: () => "https://test.invalid/" });
const downloads: string[] = [];
let online = true;
let megabytes = 1;
Object.assign(globalThis, {
  fetch: async (url: string) => {
    downloads.push(url.split("/").at(-1)!);
    if (!online) throw new TypeError("Failed to fetch");
    if (url.includes("missing")) return new Response("Not found", { status: 404 });
    return new Response(new Uint8Array(megabytes * 1024 * 1024), { headers: { "cache-control": "no-store" } });
  },
  createImageBitmap: async (file: Blob) => ({ width: file.size, height: 1, close() {} }),
});
await import("../../src/lib/keepImageFiles");
await Assets.init({ skipDetections: true });
assert.equal(loadTextures.config?.preferWorkers, false, "Pixi's image workers would download past the kept files");

const address = (name: string) => `https://files.invalid/f/${name}`;
/** Opens an image as a scene does, frees it again, and returns what was downloaded. */
async function open(name: string) {
  const before = downloads.length;
  const texture = await Assets.load<Texture>({ src: address(name), parser: "loadTextures" });
  assert.equal(texture.source.width, megabytes * 1024 * 1024, "the whole file is decoded");
  await Assets.unload(address(name));
  return downloads.slice(before);
}

assert.deepEqual(await open("map"), ["map"]);
online = false;
assert.deepEqual(await open("map"), [], "an unloaded image opens again without the network");

// A failed download is not kept: the next try asks again.
await assert.rejects(open("late"));
online = true;
assert.deepEqual(await open("late"), ["late"]);
await assert.rejects(open("missing"));
await assert.rejects(open("missing"));
assert.deepEqual(downloads.slice(-2), ["missing", "missing"]);

// Files of 20 MB: three fit, and the one used longest ago makes room.
megabytes = 20;
for (const name of ["one", "two", "three"]) await open(name);
assert.deepEqual(await open("one"), []);
assert.deepEqual(await open("four"), ["four"]);
assert.deepEqual([await open("one"), await open("three"), await open("four")], [[], [], []]);
assert.deepEqual(await open("two"), ["two"]);

// A file over the whole limit still shows, and is simply not kept.
megabytes = 65;
assert.deepEqual([await open("huge"), await open("huge")], [["huge"], ["huge"]]);

console.log("kept image files verified");
process.exit(0);
