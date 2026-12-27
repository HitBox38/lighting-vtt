import assert from "node:assert/strict";
import { Assets, DOMAdapter, ImageSource, loadTextures, Texture } from "pixi.js";

// Separate process: importing the loader replaces Pixi's own for good.
let graphicsLimit: number | null = 4096;
globalThis.screen = { width: 1920, height: 1080 } as Screen;
let touch = false;
globalThis.matchMedia = (() => ({ matches: touch })) as never;
DOMAdapter.get().createCanvas = (() => ({
  getContext: () => ({ MAX_TEXTURE_SIZE: 3379, getParameter: () => graphicsLimit, isContextLost: () => false }),
})) as never;
DOMAdapter.get().getBaseUrl = () => "https://files.invalid/";

let size = [0, 0];
let decoded!: Texture;
loadTextures.load = (async (url: string) => {
  const resource = { width: size[0], height: size[1] } as ImageBitmap;
  decoded = new Texture({ source: new ImageSource({ resource, resolution: url.includes("@2x") ? 2 : 1 }) });
  return decoded;
}) as never;

let broken = false;
let workers = 0;
globalThis.Worker = class {
  onmessage!: (event: unknown) => void;
  onerror!: () => void;
  constructor() { workers++; }
  terminate() { workers--; }
  postMessage({ resizeWidth, resizeHeight }: { resizeWidth: number; resizeHeight: number }) {
    queueMicrotask(() => {
      if (broken) this.onerror();
      else this.onmessage({ data: { small: { width: resizeWidth, height: resizeHeight } } });
    });
  }
} as never;

await import("../../src/lib/imageLoader");
await Assets.init({ skipDetections: true });
const load = (width: number, height: number, name = `${width}x${height}.webp`) => {
  size = [width, height];
  return Assets.load<Texture>(`https://files.invalid/${name}`);
};
const pixels = ({ source }: Texture) => [source.pixelWidth, source.pixelHeight];

for (const [width, height] of [[4096, 4096], [4096, 100]]) assert.equal(await load(width, height), decoded);

for (const [width, height, ...expected] of [[8192, 8192, 4096, 4096], [8192, 5461, 4096, 2731], [3001, 8191, 1501, 4096], [9000, 1, 4096, 1]]) {
  const map = await load(width, height);
  assert.deepEqual(pixels(map), expected);
  assert.deepEqual([map.width, map.height], [width, height]);
  assert.equal(map.source.resolution, expected[0] / width);
  assert.deepEqual([map.uvs.x2, map.uvs.y2], [1, 1]);
}
const sharp = await load(8192, 4096, "map@2x.webp");
assert.deepEqual([sharp.width, sharp.height, ...pixels(sharp)], [4096, 2048, 4096, 2048]);
assert.equal(workers, 0);

// A token is shrunk further, and a map with the same picture keeps its full size, whichever loads first.
for (const [first, second] of [["same.webp#token", "same.webp"], ["other.webp", "other.webp#token"]]) {
  for (const name of [first, second]) {
    const texture = await load(3024, 4032, name);
    assert.deepEqual([texture.width, texture.height], [3024, 4032]);
    assert.deepEqual(pixels(texture), name.endsWith("#token") ? [768, 1024] : [3024, 4032]);
  }
}
assert.equal(await load(1024, 1024, "small.webp#token"), decoded);
assert.equal(workers, 0);

// A phone stops at 4096 whatever its graphics can hold, on its side too. A larger screen or a scaled laptop does not.
graphicsLimit = 16384;
assert.equal(await load(8192, 8192, "desktop.webp"), decoded);
globalThis.screen = { width: 911, height: 512 } as Screen;
assert.equal(await load(8192, 8192, "laptop.webp"), decoded);
touch = true;
for (const [width, height] of [[390, 844], [844, 390]]) {
  globalThis.screen = { width, height } as Screen;
  assert.deepEqual(pixels(await load(8192, 8192, `phone${width}.webp`)), [4096, 4096]);
  assert.equal(await load(4096, 4096, `phone-small${width}.webp`), decoded);
}
// Tokens keep their own limit there.
assert.deepEqual(pixels(await load(3024, 4032, "phone.webp#token")), [768, 1024]);
graphicsLimit = 2048;
assert.deepEqual(pixels(await load(8192, 8192, "old-phone.webp")), [2048, 2048]);

// A lost graphics context does not know its limit.
graphicsLimit = null;
assert.equal(await load(8192, 8192, "lost.webp"), decoded);
graphicsLimit = 4096;

// Unloading still finds it under its own URL.
await Assets.unload("https://files.invalid/map@2x.webp");
assert.ok(sharp.destroyed);

broken = true;
await assert.rejects(load(8192, 8192, "broken.webp"), /could not be resized/);
// A token that cannot be shrunk is still drawn.
assert.equal(await load(3024, 4032, "broken.webp#token"), decoded);
// So is a phone's map, when the graphics can hold it.
graphicsLimit = 8192;
assert.equal(await load(8192, 8192, "broken-phone.webp"), decoded);
await assert.rejects(load(8193, 8192, "broken-large.webp"), /could not be resized/);
assert.equal(workers, 0);

console.log("image size limit verified");
process.exit(0);
