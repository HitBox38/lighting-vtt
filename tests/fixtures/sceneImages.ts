import { mock } from "bun:test";
import assert from "node:assert/strict";
import { Application, Assets, BrowserAdapter, DOMAdapter, ExtensionType, extensions, ResizePlugin, TickerPlugin } from "pixi.js";

// Separate process: the hook runs without a renderer, on Pixi's real asset cache and Application.
Object.assign(globalThis, { window: { location: { href: "https://test.invalid/", search: "", host: "test.invalid" } } });
DOMAdapter.set({ ...BrowserAdapter, getBaseUrl: () => "https://test.invalid/" });
mock.module("../../src/lib/convex", () => ({ convexClient: {} }));
mock.module("../../src/lib/analytics", () => ({ ANALYTICS_EVENTS: {}, capture: () => true, errorCategory: () => "other", toCountBucket: () => "0" }));
mock.module("../../src/lib/analyticsOperation", () => ({ analyticsOperationGuard: () => () => true }));
let effects: (() => () => void)[] = [];
const react = { ...(await import("react")) };
const hooks = {
  useRef: (current: unknown) => ({ current }),
  useEffect: (run: () => () => void) => { effects.push(run); },
};
mock.module("react", () => ({ ...react, ...hooks, default: { ...react, ...hooks } }));

type Texture = { url: string; destroyed: boolean; source: { pixelWidth: number; pixelHeight: number; resource: { closed: boolean; close: () => void } } };
/** Set to hold every download until the returned function is called. */
let network: Promise<void> = Promise.resolve();
extensions.add({
  extension: { type: ExtensionType.LoadParser, priority: 1000 }, id: "test", name: "test", test: () => true,
  load: async (url: string): Promise<Texture> => {
    await network;
    if (url.includes("broken")) throw new Error("offline");
    const resource = { closed: false, close: () => { resource.closed = true; } };
    // One image is over the limit for closed scenes, unless it is named as a 4096 px one (64 MB).
    const size = url.includes("4096") ? 4096 : 9000;
    return { url, destroyed: false, source: { pixelWidth: size, pixelHeight: size, resource } };
  },
  unload: (texture: Texture) => { texture.destroyed = true; },
});
await Assets.init({ skipDetections: true });
const load = (url: string) => Assets.load<Texture>(url);
/** Lets the clean-up run: it takes a few timers in a row. Counting them, unlike a fixed time, also works on a stalled machine. */
const settle = async () => { for (let i = 0; i < 20; i++) await new Promise((resolve) => setTimeout(resolve)); };

const { useSceneImages: sceneImages } = await import("../../src/components/templates/GameCanvas/hooks/useSceneImages");
const { useLightStore } = await import("../../src/stores/lightStore/lightStore");
const { useTokenStore } = await import("../../src/stores/tokenStore/tokenStore");

const url = (name: string) => `https://files.invalid/${name}.png`;
/** A real Pixi app: only its GPU renderer is a stand-in. */
function pixiApp() {
  const app = new Application();
  app.renderer = { destroy() {}, render() {} } as unknown as Application["renderer"];
  ResizePlugin.init.call(app as never, {});
  TickerPlugin.init.call(app as never, { autoStart: false });
  return app;
}
/** Mounts in React's order: the canvas effects run before the page loads the scene into the stores. */
function open(scene: string, tokens: string[] = [], { strict = false } = {}) {
  effects = [];
  const releaseAfter = sceneImages(url(scene));
  const [mount] = effects;
  let unmount = mount();
  if (strict) { unmount(); unmount = mount(); }
  if (useLightStore.getState().sceneId !== scene) {
    useLightStore.setState({ sceneId: scene });
    useTokenStore.getState().loadSceneTokens(
      tokens.map((name) => ({ id: name, name, imageUrl: url(name), imageKey: name, borderColor: "#ff0000" })), [],
    );
  }
  const app = pixiApp();
  return { app, unmount: () => unmount(), start: () => releaseAfter(app), destroyApp: () => app.destroy() };
}
const close = async (canvas: ReturnType<typeof open>) => { canvas.unmount(); canvas.destroyApp(); await settle(); };

const scenarios: Record<string, () => Promise<void>> = {
  "last scene is kept": async () => {
    const one = open("one", ["goblin"]);
    one.start();
    const images = [await load(url("one")), await load(url("goblin"))];
    await close(one);
    assert(images.every((image) => !image.destroyed), "going straight back must be instant");
    const again = open("one", ["goblin"]);
    again.start();
    await settle();
    assert.equal(await load(url("one")), images[0]);
    assert(images.every((image) => !image.destroyed));
    await close(again);
    for (const name of ["two", "three"]) {
      const other = open(name);
      other.start();
      await close(other);
    }
    assert(images.every((image) => image.destroyed && image.source.resource.closed));
    assert.equal((await load(url("one"))).destroyed, false, "an older scene can open again");
  },
  "closed scenes within the limit": async () => {
    const names = ["a-4096", "b-4096", "c-4096", "d-4096", "e-4096"];
    const maps: Texture[] = [];
    for (const name of [...names.slice(0, 4), names[0], names[4]]) {
      const scene = open(name);
      scene.start();
      maps.push(await load(url(name)));
      await close(scene);
    }
    assert.equal(maps[4], maps[0], "the fourth-last scene was still decoded");
    // Reopening "a" made "b" the oldest.
    assert.deepEqual([0, 1, 2, 3, 5].map((map) => maps[map].destroyed), [false, true, false, false, false]);
  },
  "at most one closed scene over the limit": async () => {
    const maps: Texture[] = [];
    for (const name of ["one", "two", "three", "four"]) {
      const scene = open(name);
      scene.start();
      maps.push(await load(url(name)));
      await close(scene);
      assert.deepEqual(maps.map((map) => map.destroyed), maps.map((map) => map !== maps.at(-1)));
    }
  },
  "straight to another scene": async () => {
    const one = open("one", ["goblin", "wolf"]);
    one.start();
    const [map, goblin, wolf] = [await load(url("one")), await load(url("goblin")), await load(url("wolf"))];
    one.unmount();
    const two = open("two", ["goblin"]);
    two.start();
    await settle();
    assert.deepEqual([map.destroyed, goblin.destroyed, wolf.destroyed], [false, false, false], "the closing app can still draw");
    one.destroyApp();
    await settle();
    assert.deepEqual([map.destroyed, goblin.destroyed], [true, false]);
  },
  "previous scene's tokens at first": async () => {
    const one = open("one", ["goblin"]);
    one.start();
    const goblin = await load(url("goblin"));
    await close(one);
    // The token layer of the next canvas can draw before the page has replaced the tokens in the store.
    const two = open("two", ["wolf"]);
    two.start();
    await settle();
    assert.equal(goblin.destroyed, false);
    await close(two);
    open("three").start();
    await close(open("four"));
    assert.equal(goblin.destroyed, true, "later scenes do not hold it");
  },
  "smaller copies of token images": async () => {
    const one = open("one", ["goblin"]);
    one.start();
    const copy = await load(`${url("goblin")}#token`);
    await close(one);
    assert.equal(copy.destroyed, false, "the last scene stays whole");
    for (const name of ["two", "three"]) {
      const other = open(name);
      other.start();
      await close(other);
    }
    assert(copy.destroyed && copy.source.resource.closed);
  },
  "load in flight": async () => {
    let arrive = () => {};
    network = new Promise((resolve) => { arrive = resolve; });
    const one = open("one");
    one.start();
    const late = load(url("one"));
    await close(one);
    const two = open("two");
    two.start();
    await close(two);
    const again = open("one");
    again.start();
    const reopened = load(url("one"));
    arrive();
    assert.equal(await late, await reopened);
    await settle();
    assert.equal((await reopened).destroyed, false);
    await load(url("four"));
    network = new Promise((resolve) => { arrive = resolve; });
    const three = open("three");
    three.start();
    const abandoned = load(url("three"));
    await close(three);
    const four = open("four");
    four.start();
    await close(four);
    arrive();
    await settle();
    assert((await abandoned).destroyed);
  },
  "failed load": async () => {
    const one = open("broken");
    one.start();
    const failing = assert.rejects(load(url("broken")));
    await close(one);
    await failing;
    open("two").start();
    await settle();
    await assert.rejects(load(url("broken")));
  },
  "strict mode": async () => {
    const one = open("one", ["goblin"], { strict: true });
    one.start();
    const image = await load(url("one"));
    await settle();
    assert.equal(image.destroyed, false);
    await close(one);
    open("two", [], { strict: true }).start();
    await settle();
    assert(image.destroyed);
  },
  "closed before the app started": async () => {
    const one = open("one");
    const image = await load(url("one"));
    await close(one);
    one.start();
    open("two").start();
    await settle();
    assert(image.destroyed);
  },
  "blob: map": async () => {
    const blob = "blob:https://test.invalid/map";
    effects = [];
    const releaseAfter = sceneImages(blob);
    effects[0]();
    const app = pixiApp();
    releaseAfter(app);
    const map = await load(blob);
    app.destroy();
    open("two").start();
    await settle();
    assert.equal(map.destroyed, false, "a revoked blob: URL cannot be loaded again");
  },
  // The next three fail when a Pixi update changes what the hook relies on, or when such a change would destroy an image in use.
  "Pixi tears an app down as expected": async () => {
    const { app } = open("one");
    let tickerStopped = false;
    app.stage.once("destroyed", () => { tickerStopped = !app.ticker; });
    app.destroy();
    assert(tickerStopped, "no frame can be drawn after the event");
    assert.equal(app.stage, null);
    const loading = load(url("one"));
    assert(Assets.loader.promiseCache[url("one")]?.promise instanceof Promise, "a load in flight can be awaited");
    await loading;
  },
  "destroyed event without a destroyed app": async () => {
    const one = open("one");
    one.start();
    const map = await load(url("one"));
    open("two").start();
    one.app.stage.emit("destroyed", one.app.stage);
    await settle();
    assert.equal(map.destroyed, false);
  },
  "no list of running loads": async () => {
    const { promiseCache } = Assets.loader;
    await load(url("two"));
    let arrive = () => {};
    network = new Promise((resolve) => { arrive = resolve; });
    const one = open("one");
    one.start();
    const late = load(url("one"));
    await close(one);
    Object.defineProperty(Assets.loader, "promiseCache", { configurable: true, value: undefined });
    const two = open("two");
    two.start();
    await close(two);
    Object.defineProperty(Assets.loader, "promiseCache", { configurable: true, writable: true, value: promiseCache });
    arrive();
    assert.equal((await late).destroyed, false);
  },
};
const scenario = process.argv[2];
await scenarios[scenario]();
console.log(`${scenario} verified`);
process.exit(0);
