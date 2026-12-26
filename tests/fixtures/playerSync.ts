import { mock } from "bun:test";
import assert from "node:assert/strict";
import type { SyncState } from "../../src/lib/windowSync";

// Separate process: a player window's stores, fed through the channel the GM window posts to.
let receive: (event: { data: unknown }) => void = () => {};
Object.assign(globalThis, {
  window: Object.assign(globalThis, { location: new URL("https://test.invalid/scene?id=s&isGM=false") }),
  BroadcastChannel: class { addEventListener(_: string, listener: typeof receive) { receive = listener; } postMessage() {} },
});
mock.module("../../src/lib/convex", () => ({ convexClient: {} }));
mock.module("sonner", () => ({ toast: { error() {} } }));
const warn = console.warn;
console.warn = () => {};
const { useLightStore } = await import("../../src/stores/lightStore/lightStore");
const { useTokenStore } = await import("../../src/stores/tokenStore/tokenStore");
console.warn = warn;

const light = (id: string) => ({ id, type: "radial" as const, x: 1, y: 2, radius: 300, color: "#ffffff", intensity: 1, locked: false, hidden: false });
const mirror = (id: string) => ({ id, x1: 0, y1: 0, x2: 9, y2: 9, locked: false, fixedWidth: false, hidden: false });
const effect = (id: string) => ({ id, effectId: "fire", version: 1, x: 1, y: 2, radius: 100, rotation: 0, params: { speed: 1, tint: "#ff0000" } });
const token = (id: string) => ({ id, templateId: "hero", x: 1, y: 2, size: 22, hidden: false });
const gm = {
  lights: [light("a"), light("b")],
  mirrors: [mirror("a"), mirror("b")],
  effects: [effect("a"), effect("b")],
  tokenTemplates: [{ id: "hero", name: "Hero", imageUrl: "https://test.invalid/hero.png", imageKey: "hero", borderColor: "#ffffff" }],
  tokens: [token("a"), token("b")],
  activePresetId: null,
} as SyncState;

const read = () => {
  const { lights, mirrors, effects } = useLightStore.getState();
  const { tokenTemplates, tokens } = useTokenStore.getState();
  return { lights, mirrors, effects, tokenTemplates, tokens };
};
/** Every message is a structured clone, like over a real BroadcastChannel. */
const sync = (state: SyncState = gm) => {
  receive({ data: structuredClone({ type: "state-update", state: { ...state, sceneId: "s" } }) });
  const now = read();
  assert.deepEqual({ ...now, activePresetId: null }, state, "the stores show exactly what was sent");
  return now;
};
const kept = (after: ReturnType<typeof read>, before: ReturnType<typeof read>) =>
  Object.fromEntries(Object.entries(after).map(([key, value]) => [key, value === before[key as keyof typeof before]]));
// Templates are always replaced, which is what retries token images that failed to load.
const all = { lights: true, mirrors: true, effects: true, tokenTemplates: false, tokens: true };

// Before the scene loads neither side has an id, which must not count as the same scene.
receive({ data: structuredClone({ type: "state-update", state: { ...gm, sceneId: null } }) });
assert.deepEqual(read().lights, [], "a message without a scene is ignored before this window's scene loads");
useLightStore.setState({ sceneId: "s" });

let before = sync();
assert.deepEqual(kept(sync(), before), all, "an identical message changes nothing");

gm.tokens[0].x = 50;
let after = sync();
assert.deepEqual(kept(after, before), { ...all, tokens: false }, "a token move leaves lights, mirrors and effects alone");
assert.notEqual(after.tokens[0], before.tokens[0]);
assert.equal(after.tokens[1], before.tokens[1]);

// The server stores no undefined fields and does not promise a key order.
const reordered = <T extends object>(items: T[]) => items.map((item) => Object.fromEntries(Object.entries(item).reverse()) as T);
before = after;
after = sync({ ...gm, lights: reordered(gm.lights), mirrors: reordered(gm.mirrors), effects: reordered(gm.effects), tokens: reordered(gm.tokens) });
assert.deepEqual(kept(after, before), all, "key order is not a change");

for (const [name, change] of Object.entries({
  "light moved": () => { gm.lights[0].x = 7; },
  "light hidden": () => { gm.lights[0].hidden = true; },
  "optional field gone": () => { delete (gm.lights[0] as { hidden?: boolean }).hidden; },
  "light added": () => { gm.lights.push(light("c")); },
  "lights reordered": () => { gm.lights.reverse(); },
  "light removed": () => { gm.lights.pop(); },
})) {
  before = after;
  change();
  after = sync();
  assert.deepEqual(kept(after, before), { ...all, lights: false }, name);
  const untouched = after.lights.find(({ id }) => id === "b");
  assert.equal(untouched, before.lights.find(({ id }) => id === "b"), `${name}: other lights are kept`);
}

before = after;
gm.effects[0].params = { speed: 1, tint: "#ff0080" };
gm.mirrors[1].hidden = true;
after = sync();
assert.deepEqual(kept(after, before), { ...all, effects: false, mirrors: false }, "a nested effect value and a mirror toggle are changes");
assert.equal(after.effects[1], before.effects[1]);

// Several messages lost, then one full state.
gm.lights = [light("z")];
gm.mirrors = [];
gm.tokens = [];
sync();

// Another scene tab in the same browser, and one that has no scene of its own to show.
gm.lights = [light("kept")];
sync();
for (const sceneId of ["other", null]) {
  receive({ data: structuredClone({ type: "state-update", state: { ...gm, lights: [], sceneId } }) });
  assert.deepEqual(read().lights, gm.lights, `a message from scene ${sceneId} is ignored`);
}

console.log("player sync verified");
process.exit(0);
