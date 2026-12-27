import assert from "node:assert/strict";
import { Container, type Application, type Sprite } from "pixi.js";
import { mapTileGrid } from "../../shared/mapTiles";

// Separate process: replaces the browser's fetch, decoder and timers.
const windowEvents = new EventTarget();
globalThis.window = windowEvents as never;
let touch = false;
globalThis.matchMedia = (() => ({ matches: touch })) as never;
Object.defineProperty(globalThis, "navigator", { value: { userAgent: "Chrome" }, configurable: true });

type Request = { file: number; signal: AbortSignal; answer(ok?: boolean): void };
let requests: Request[] = [];
let open = 0;
globalThis.fetch = ((url: string, { signal }: { signal: AbortSignal }) => new Promise((done, fail) => {
  signal.addEventListener("abort", () => fail(signal.reason));
  requests.push({ file: Number(url.split("/").at(-1)), signal, answer: (ok = true) => done({ ok, status: ok ? 200 : 404, blob: async () => new Blob() }) });
})) as never;
globalThis.createImageBitmap = (async () => {
  open++;
  return { width: 512, height: 512, close() { open--; } };
}) as never;
const timers: (() => void)[] = [];
globalThis.setTimeout = ((run: () => void) => timers.push(run)) as never;
globalThis.clearTimeout = (() => {}) as never;
const settle = () => new Promise((done) => setImmediate(done));

const { createMapTileLayer } = await import("../../src/components/templates/GameCanvas/mapTileLayer");

const MB = 1024 * 1024;
function scene({ width = 8192, height = 8192, screen = { width: 1000, height: 800 }, resolution = 1, memoryLimit = undefined as number | undefined } = {}) {
  requests = [];
  const updates = new Set<() => void>();
  let onGpu = 0;
  let most = 0;
  const canvas = new EventTarget();
  const app = {
    screen, canvas,
    ticker: { add: (update: () => void) => updates.add(update), remove: (update: () => void) => updates.delete(update) },
    renderer: { resolution, texture: { initSource: (source: { once(name: string, run: () => void): void }) => {
      most = Math.max(most, ++onGpu);
      source.once("destroy", () => onGpu--);
    } } },
  };
  const camera = new Container();
  const layer = camera.addChild(new Container());
  const { fileCount } = mapTileGrid(width, height)!;
  const keys = Array.from({ length: fileCount }, (_, i) => String(i));
  const destroy = createMapTileLayer(app as unknown as Application, layer, { width, height, baseUrl: "https://files.invalid/", keys }, memoryLimit, memoryLimit);
  const frame = () => { for (const update of updates) update(); };
  const look = (x: number, y: number, zoom = 1) => {
    camera.scale.set(zoom);
    camera.position.set(-x * zoom, -y * zoom);
    frame();
  };
  /** Answers everything asked for until the view is complete. Returns how much that was. */
  const load = async () => {
    let answered = 0;
    for (let quiet = 0; quiet < 2;) {
      const waiting = requests.splice(0);
      answered += waiting.length;
      quiet = waiting.length ? 0 : quiet + 1;
      for (const request of waiting) request.answer();
      await settle();
      for (let i = 0; i < 4; i++) frame();
    }
    return answered;
  };
  const places = () => (layer.children as Sprite[]).map(({ x, y }) => `${x / 512},${y / 512}`).sort();
  return { app, canvas, camera, layer, updates, destroy, frame, look, load, places, gpu: () => onGpu, most: () => most };
}

// Zoomed out, the overview is enough: no request at all, and none for a camera that stands still.
let s = scene();
s.look(0, 0, 0.25);
assert.equal(s.layer.visible, false);
assert.equal(requests.length, 0);

// Zoomed in: tiles in view first, then one ring, at most 6 at a time, each in its place and closed after its upload.
s.look(512 * 4, 512 * 4);
assert.equal(s.layer.visible, true);
assert.deepEqual(requests.slice(0, 4).map(({ file }) => file).sort((a, b) => a - b), [69, 70, 85, 86]);
assert.equal(requests.length, 6);
s.frame();
assert.equal(requests.length, 6);
await s.load();
assert.deepEqual(s.places(), [3, 4, 5, 6].flatMap((x) => [3, 4, 5, 6].map((y) => `${x},${y}`)).sort());
assert.equal(open, 0);

// A small pan shows what the ring already loaded, and asks only for the next column.
requests = [];
s.look(512 * 5, 512 * 4);
assert.deepEqual(requests.map(({ file }) => (file - 1) % 16), [7, 7, 7, 7]);

// A far jump drops requests that are no longer needed, also one that is already decoded.
requests[0].answer();
await settle();
const left = requests.slice(1);
requests = [];
s.look(0, 0);
assert.ok(left.every(({ signal }) => signal.aborted));
assert.equal(open, 0);
await s.load();
assert.ok(s.places().includes("0,0"));

// Off the map there is nothing to load.
requests = [];
s.look(20000, 0);
s.look(-5000, 0);
assert.equal(requests.length, 0);

// A missing tile is asked for 3 times and then left to the overview, without stopping the others.
s.destroy();
assert.deepEqual([s.gpu(), open, s.updates.size], [0, 0, 0]);
s = scene();
s.look(512 * 4, 512 * 4);
let missing = 0;
for (let round = 0; round < 12; round++) {
  for (const { file, answer } of requests.splice(0)) {
    if (file === 69) missing++;
    answer(file !== 69);
  }
  await settle();
  for (let i = 0; i < 4; i++) s.frame();
  for (const run of timers.splice(0)) run();
}
assert.equal(missing, 3);
assert.equal(s.places().length, 15);
// Back online, it gets another chance.
windowEvents.dispatchEvent(new Event("online"));
s.frame();
await s.load();
assert.equal(s.places().length, 16);

// A lost graphics context loses the tiles. Restored, they are loaded again.
requests = [];
s.canvas.dispatchEvent(new Event("webglcontextlost"));
assert.deepEqual([s.gpu(), s.layer.children.length], [0, 0]);
s.look(512 * 4 + 1, 512 * 4);
assert.equal(requests.length, 0);
s.canvas.dispatchEvent(new Event("webglcontextrestored"));
s.frame();
await s.load();
assert.ok(s.gpu() >= 16);
// The stage can be destroyed first, when the whole canvas closes.
s.camera.destroy({ children: true });
s.app.ticker = null as never;
s.destroy();
assert.deepEqual([s.gpu(), open], [0, 0]);

// The limit holds for a long tour at every zoom, also when the view alone needs more.
for (const [memoryLimit, screen] of [[20 * MB, { width: 1000, height: 800 }], [6 * MB, { width: 3840, height: 2160 }]] as const) {
  s = scene({ memoryLimit, screen });
  for (let i = 0; i < 12; i++) {
    s.look((i * 1777) % 7000, (i * 2311) % 7000, [0.5, 1, 3][i % 3]);
    if (i % 4) await s.load();
  }
  s.look(1000, 1000, 1);
  await s.load();
  assert.ok(s.most() <= memoryLimit / MB && s.gpu() > 0, `${s.most()} tiles`);
  s.destroy();
  assert.deepEqual([s.gpu(), open], [0, 0]);
}
assert.ok(!s.places().length);

// The last column and row are narrower, and nothing past them is asked for.
s = scene({ width: 5000, height: 4100 });
s.look(4500, 3700);
await s.load();
assert.ok(s.places().includes("9,8"));
assert.ok(s.places().every((place) => { const [x, y] = place.split(",").map(Number); return x < 10 && y < 9; }));
s.destroy();

// Touch devices stay at 64 MB by themselves.
touch = true;
s = scene({ screen: { width: 1366, height: 1024 } });
for (let i = 0; i < 12; i++) { s.look((i % 4) * 1800, Math.floor(i / 4) * 1800, 0.6); await s.load(); }
assert.ok(s.most() <= 64 && s.most() > 30, `${s.most()} tiles`);
s.destroy();

// On phones and a tablet, at every zoom and place, the whole view comes from the smallest level that is sharp enough.
const { levels } = mapTileGrid(8192, 8192)!;
for (const [width, height, resolution, needed] of [[390, 844, 3, 66], [440, 956, 3, 91], [412, 915, 3.5, 98], [1024, 1366, 2, 108]]) {
  const name = `${width}x${height}@${resolution}`;
  s = scene({ screen: { width, height }, resolution });
  // Just over the point where the full map is needed, a view takes the most tiles.
  const hardest = 0.501 / resolution;
  let most = 0;
  for (const zoom of [0.27 / resolution, 1, 0.4 / resolution, 0.5, hardest, 0.3, 0.55 / resolution, 0.2]) {
    const expected = levels[zoom * resolution <= 0.5 ? 1 : 0];
    for (let i = 0; i < 6; i++) {
      const view = { x: 700 + i * 333, y: 500 + i * 277, width: width / zoom, height: height / zoom };
      s.look(view.x, view.y, zoom);
      await s.load();
      const tiles = (s.layer.children as Sprite[]).filter(({ visible }) => visible);
      const size = 512 * 8192 / expected.width;
      assert.ok(tiles.every((tile) => tile.width === size), `${name}: mixed or wrong levels at ${zoom}`);
      let inView = 0;
      for (let x = Math.floor(view.x / size); x * size < Math.min(8192, view.x + view.width); x++) {
        for (let y = Math.floor(view.y / size); y * size < Math.min(8192, view.y + view.height); y++) {
          inView++;
          assert.ok(tiles.some((tile) => tile.x === x * size && tile.y === y * size), `${name}: a gap at ${zoom}`);
        }
      }
      // Only the view itself may take more than 64 MB. What earlier views left is gone once it is complete.
      assert.ok(s.gpu() <= Math.max(64, inView), `${name}: ${s.gpu()} tiles for ${inView} in view at ${zoom}`);
      most = Math.max(most, inView);
    }
  }
  assert.ok(most > 48 && most <= needed && s.most() <= 112, `${name}: ${s.most()} tiles, ${most} in view`);

  // Zooming in to there, the tiles on the screen stay until sharper ones cover them.
  s.look(700, 500, 0.48 / resolution);
  await s.load();
  s.look(700, 500, hardest);
  let uncovered = 0;
  while (requests.length > 0) {
    requests.shift()!.answer();
    await settle();
    s.frame();
    const tiles = (s.layer.children as Sprite[]).filter(({ visible }) => visible);
    let gaps = 0;
    for (let x = 750; x < 700 + width / hardest; x += 256) for (let y = 550; y < Math.min(8192, 500 + height / hardest); y += 256) {
      if (!tiles.some((tile) => x >= tile.x && x < tile.x + tile.width && y >= tile.y && y < tile.y + tile.height)) gaps++;
    }
    uncovered = Math.max(uncovered, gaps);
  }
  assert.equal(uncovered, 0, `${name}: the overview shows again`);
  assert.ok(s.most() <= 112, `${name}: ${s.most()} tiles`);
  // Zoomed out to the overview, nothing more is needed.
  s.look(0, 0, hardest);
  await s.load();
  s.look(0, 0, 0.2 / resolution);
  assert.ok(s.gpu() <= 64, `${name}: ${s.gpu()} tiles behind the overview`);
  s.destroy();
}

s = scene({ screen: { width: 390, height: 844 }, resolution: 3 });
s.look(3000, 3000, 0.2);
await s.load();
// While another level loads, the tiles of the last one stay. A short pan asks for the next ones only.
s.look(3000, 3000, 0.12);
assert.ok((s.layer.children as Sprite[]).some(({ visible, width }) => visible && width === 512));
await s.load();
s.look(3300, 3300, 0.12);
const asked = await s.load();
assert.ok(asked <= 17, `${asked} requests`);
s.destroy();
console.log("map tile layer verified");
