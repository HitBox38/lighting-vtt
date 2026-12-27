import assert from "node:assert/strict";
import { act, createElement, StrictMode, useEffect } from "react";
import { createTestContainer } from "./reactDom";

// Separate process: Pixi's own loader runs, only the network and the image decoder are replaced.
const container = createTestContainer("/scene");
type Request = { url: string; respond: (ok: boolean) => void };
const requests: Request[] = [];
const online = new Set<() => void>();
const timers = new Map<number, { delay: number; run: () => void }>();
let nextTimer = 0;
Object.assign(globalThis, {
  addEventListener: (type: string, run: () => void) => { if (type === "online") online.add(run); },
  removeEventListener: (type: string, run: () => void) => { if (type === "online") online.delete(run); },
  fetch: (url: string) => new Promise((done) => requests.push({ url: url.replace("#token", ""), respond: (ok) => done(new Response("image", { status: ok ? 200 : 500 })) })),
  createImageBitmap: async () => ({ width: 1, height: 1, close() {} }),
});
console.error = () => {};
const { createRoot } = await import("react-dom/client");
const { Assets, loadTextures } = await import("pixi.js");
const { useTokenTextures } = await import("@/components/organisms/TokenLayer/hooks/useTokenTextures");
loadTextures.config!.preferWorkers = false;
await Assets.init({ skipDetections: true });
globalThis.setTimeout = ((run: () => void, delay = 0) => { timers.set(++nextTimer, { delay, run }); return nextTimer; }) as unknown as typeof setTimeout;
globalThis.clearTimeout = ((id: number) => { timers.delete(id); }) as unknown as typeof clearTimeout;

const url = (name: string) => `https://images.invalid/${name}.png`;
const template = (id: string, image = id) => ({ id, name: id, imageUrl: url(image), imageKey: id, borderColor: "#ffffff" });
let shown: ReturnType<typeof useTokenTextures> = {};
function Probe({ templates }: { templates: ReturnType<typeof template>[] }) {
  const textures = useTokenTextures(templates);
  useEffect(() => { shown = textures; });
  return null;
}
const settle = () => act(async () => { for (let i = 0; i < 40; i++) await Promise.resolve(); });
let root = createRoot(container as unknown as Element);
const render = async (...templates: ReturnType<typeof template>[]) => {
  await act(async () => root.render(createElement(StrictMode, null, createElement(Probe, { templates }))));
  await settle();
};
const runTimers = async (delay: number) => {
  const due = [...timers].filter(([, timer]) => timer.delay === delay);
  due.forEach(([id]) => timers.delete(id));
  await act(async () => due.forEach(([, timer]) => timer.run()));
  await settle();
};
const answer = async (name: string, ok = true) => {
  const index = requests.findIndex((request) => request.url === url(name));
  assert.notEqual(index, -1, `${name} was requested`);
  requests.splice(index, 1)[0].respond(ok);
  await settle();
};
const waiting = () => requests.map((request) => request.url.slice(23, -4)).sort().join();
const delays = () => [...timers.values()].map((timer) => timer.delay);
const ids = () => Object.keys(shown).sort().join();

// Strict Mode and two templates with one image still make one request per image.
const party = () => [template("hero"), template("twin", "hero"), template("slow"), template("broken")];
await render(...party());
assert.equal(waiting(), "broken,hero,slow");

// Each token shows as soon as its own image is ready.
await answer("hero");
assert.equal(ids(), "hero,twin");
await answer("broken", false);

// The player window gets a new array with every message of a drag: nothing is asked for again.
for (let i = 0; i < 20; i++) await render(...party());
assert.equal(waiting(), "slow");
assert.deepEqual(delays(), [1000]);

// Retries slow down to one a minute and never stop, so a long outage still recovers.
const seen: number[] = [];
for (let i = 0; i < 8; i++) {
  seen.push(...delays());
  await runTimers(delays()[0]);
  await answer("broken", false);
}
assert.deepEqual(seen, [1000, 2000, 4000, 8000, 16_000, 32_000, 60_000, 60_000]);

// Coming back online retries at once, and only what failed.
online.forEach((run) => run());
await settle();
assert.equal(waiting(), "broken,slow");
assert.deepEqual(delays(), []);
await answer("broken");
await answer("slow");
assert.equal(ids(), "broken,hero,slow,twin");

// A template whose image changes gets the new image.
const before = shown.hero;
await render(template("hero", "hero2"));
await answer("hero2");
assert.notEqual(shown.hero, before);
assert.equal(shown.hero, Assets.get(url("hero2") + "#token"));

// Leaving the scene ends the retries and ignores images that arrive later.
await render(template("late"), template("lost"));
await answer("lost", false);
await act(async () => root.unmount());
assert.deepEqual(delays(), []);
assert.equal(online.size, 0);
await answer("late", false);
assert.deepEqual(delays(), []);

// An image unloaded after its scene closed is loaded again, not reused.
const unloaded = Assets.get(url("hero") + "#token");
await Assets.unload(url("hero") + "#token");
root = createRoot(container as unknown as Element);
await render(template("hero"));
assert.equal(ids(), "");
await answer("hero");
assert.notEqual(shown.hero, unloaded);
assert.equal(shown.hero.destroyed, false);

console.log("Token textures verified");
process.exit(0);
