import assert from "node:assert/strict";

// Separate process: replaces the browser's canvas, worker and bitmaps.
let encoder = "image/webp";
let alpha = 255;
let open = 0;
let drawn: string[] = [];
const bitmap = (width: number, height: number, name: string) => { open++; return { width, height, name, close() { open--; } }; };
globalThis.createImageBitmap = (async (image: { width: number; height: number }, x?: number, y?: number, w?: number, h?: number) =>
  x === undefined ? bitmap(image.width, image.height, "copy") : bitmap(w!, h!, `${x},${y}`)) as never;
globalThis.document = { createElement: () => {
  const canvas = {
    width: 0, height: 0,
    getContext: () => ({
      drawImage: (image: { name: string; width: number; height: number }) => { if (canvas.width !== 256) drawn.push(`${image.name} ${image.width}x${image.height}`); },
      getImageData: () => ({ data: new Uint8ClampedArray(256 * 256 * 4).fill(255).fill(alpha, 4000, 4004) }),
    }),
    toBlob: (done: (blob: Blob) => void) => done(new Blob(["x"], { type: encoder })),
  };
  return canvas;
} } as never;
globalThis.Worker = class {
  onmessage!: (event: unknown) => void;
  terminate() {}
  postMessage({ image, resizeWidth, resizeHeight }: { image: { close(): void }; resizeWidth: number; resizeHeight: number }) {
    image.close();
    queueMicrotask(() => this.onmessage({ data: { small: bitmap(resizeWidth, resizeHeight, "small") } }));
  }
} as never;
let screenSize = { width: 1920, height: 1080 };
let mouse = true;
Object.defineProperty(globalThis, "screen", { get: () => screenSize });
globalThis.matchMedia = ((query: string) => ({ matches: query === "(pointer: fine)" && mouse })) as never;

const { canCutMapTiles, cutMapTiles } = await import("../../src/utils/cutMapTiles");
const map = (width: number, height: number) => ({ width, height }) as ImageBitmap;

// The overview first, then the tiles row by row. The last ones are only as large as the map.
const files = (await cutMapTiles(map(4500, 600)))!;
assert.deepEqual(files.map(({ name, type }) => `${name} ${type}`), Array.from({ length: 19 }, (_, i) => `${i}.webp image/webp`));
assert.deepEqual([drawn[0], drawn[1], drawn[9], drawn[10], drawn[18]],
  ["small 2048x273", "0,0 512x512", "4096,0 404x512", "0,512 512x88", "4096,512 404x88"]);
assert.equal(open, 0);

// Then the same again from the map at half its size.
drawn = [];
assert.equal((await cutMapTiles(map(6000, 1000)))!.length, 1 + 12 * 2 + 6);
assert.deepEqual([drawn[0], drawn[24], drawn[25], drawn[30]], ["small 2048x341", "5632,512 368x488", "0,0 512x500", "2560,0 440x500"]);
assert.equal(open, 0);

// Small maps, see-through maps and browsers without a WebP encoder keep the original.
assert.equal(await cutMapTiles(map(4096, 4096)), null);
alpha = 254;
assert.equal(await cutMapTiles(map(4500, 600)), null);
alpha = 255;
encoder = "image/png";
drawn = [];
assert.equal(await cutMapTiles(map(4500, 600)), null);
assert.equal(drawn.length, 1);
assert.equal(open, 0);

// Never on a phone or tablet.
assert.equal(canCutMapTiles(), true);
screenSize = { width: 844, height: 390 };
assert.equal(canCutMapTiles(), false);
screenSize = { width: 1366, height: 1024 };
mouse = false;
assert.equal(canCutMapTiles(), false);
console.log("cutting map tiles verified");
