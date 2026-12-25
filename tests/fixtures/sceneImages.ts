import { mock } from "bun:test";
import assert from "node:assert/strict";
import { Assets, BrowserAdapter, Container, DOMAdapter, ExtensionType, extensions, type Application } from "pixi.js";

// Separate process: the hook runs without a renderer, on Pixi's real asset cache and stage.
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

type Texture = { url: string; destroyed: boolean; source: { resource: { closed: boolean; close: () => void } } };
/** Set to hold every download until the returned function is called. */
let network: Promise<void> = Promise.resolve();
extensions.add({
  extension: { type: ExtensionType.LoadParser, priority: 1000 }, id: "test", name: "test", test: () => true,
  load: async (url: string): Promise<Texture> => {
    await network;
    if (url.includes("broken")) throw new Error("offline");
    const resource = { closed: false, close: () => { resource.closed = true; } };
    return { url, destroyed: false, source: { resource } };
  },
  unload: (texture: Texture) => { texture.destroyed = true; },
});
await Assets.init({ skipDetections: true });
const load = (url: string) => Assets.load<Texture>(url);
const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

const { useSceneImages: sceneImages } = await import("../../src/components/templates/GameCanvas/hooks/useSceneImages");
const { useLightStore } = await import("../../src/stores/lightStore/lightStore");
const { useTokenStore } = await import("../../src/stores/tokenStore/tokenStore");

const url = (name: string) => `https://files.invalid/${name}.png`;
/** Mounts in React's order: the canvas effects run before the page loads the scene into the stores. */
function open(scene: string, tokens: string[] = [], { strict = false } = {}) {
  effects = [];
  const releaseAfter = sceneImages(url(scene), scene);
  const [mount] = effects;
  let unmount = mount();
  if (strict) { unmount(); unmount = mount(); }
  if (useLightStore.getState().sceneId !== scene) {
    useLightStore.setState({ sceneId: scene });
    useTokenStore.getState().loadSceneTokens(
      tokens.map((name) => ({ id: name, name, imageUrl: url(name), imageKey: name, borderColor: "#ff0000" })), [],
    );
  }
  const app = { stage: new Container() } as unknown as Application;
  return { app, unmount: () => unmount(), start: () => releaseAfter(app), destroyApp: () => { app.stage.destroy(); app.stage = null as never; } };
}
const close = async (canvas: ReturnType<typeof open>) => { canvas.unmount(); canvas.destroyApp(); await settle(); };

const scenarios: Record<string, () => Promise<void>> = {
  "after the app is destroyed": async () => {
    const one = open("one", ["goblin"]);
    one.start();
    const images = [await load(url("one")), await load(url("goblin"))];
    one.unmount();
    await settle();
    assert(images.every((image) => !image.destroyed), "the closing app can still draw");
    one.destroyApp();
    await settle();
    assert(images.every((image) => image.destroyed && image.source.resource.closed));
    assert.equal((await load(url("one"))).destroyed, false, "the scene can open again");
  },
  "shared token": async () => {
    const one = open("one", ["goblin", "wolf"]);
    one.start();
    const [goblin, wolf] = [await load(url("goblin")), await load(url("wolf"))];
    one.unmount();
    const two = open("two", ["goblin"]);
    two.start();
    one.destroyApp();
    await settle();
    assert.deepEqual([goblin.destroyed, wolf.destroyed], [false, true]);
    await close(two);
    assert(goblin.destroyed);
  },
  "same scene again": async () => {
    const first = open("one", ["goblin"]);
    first.start();
    const images = [await load(url("one")), await load(url("goblin"))];
    first.unmount();
    first.destroyApp();
    const second = open("one", ["goblin"]);
    second.start();
    await settle();
    assert(images.every((image) => !image.destroyed));
    await close(second);
    assert(images.every((image) => image.destroyed));
  },
  "load in flight": async () => {
    let arrive = () => {};
    network = new Promise((resolve) => { arrive = resolve; });
    const one = open("one");
    one.start();
    const late = load(url("one"));
    await close(one);
    const again = open("one");
    again.start();
    const reopened = load(url("one"));
    arrive();
    assert.equal(await late, await reopened);
    await settle();
    assert.equal((await reopened).destroyed, false);
    network = new Promise((resolve) => { arrive = resolve; });
    const two = open("two");
    two.start();
    const abandoned = load(url("two"));
    await close(two);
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
    const two = open("broken");
    two.start();
    await assert.rejects(load(url("broken")));
    await close(two);
  },
  "strict mode": async () => {
    const one = open("one", ["goblin"], { strict: true });
    one.start();
    const image = await load(url("one"));
    await settle();
    assert.equal(image.destroyed, false);
    await close(one);
    assert(image.destroyed);
  },
  "closed before the app started": async () => {
    const one = open("one");
    const image = await load(url("one"));
    await close(one);
    one.start();
    await settle();
    assert(image.destroyed);
  },
};
const scenario = process.argv[2];
await scenarios[scenario]();
console.log(`${scenario} verified`);
process.exit(0);
