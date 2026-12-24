import { mock } from "bun:test";
import assert from "node:assert/strict";
import { ConvexError } from "convex/values";
import { getFunctionName, type FunctionReference } from "convex/server";
import type { LightPreset } from "@shared/index";

// Analytics are declined here: taking a change back must not depend on them.
// Separate process: the real stores run against a backend that answers when told to.
type Args = { preset?: LightPreset; presetId?: string; tokens?: object[] };
type Call = { name: string; args: Args; resolve: () => void; reject: (error: Error) => void };
/** Preset changes, and saves of the scene itself. */
const calls: Call[] = [];
const sceneSaves: Call[] = [];
const toasts: string[] = [];
Object.assign(globalThis, {
  window: { location: { href: "https://test.invalid/scene", search: "", host: "test.invalid" } },
  BroadcastChannel: class { addEventListener() {} removeEventListener() {} postMessage() {} },
});
mock.module("../../src/lib/convex", () => ({ convexClient: {
  mutation: (name: FunctionReference<"mutation">, args: Args) => new Promise<void>((resolve, reject) => {
    const call = { name: getFunctionName(name), args, resolve, reject };
    (call.name === "scenes:update" ? sceneSaves : calls).push(call);
  }),
} }));
mock.module("sonner", () => ({ toast: { error: (message: string) => { toasts.push(message); } } }));
mock.module("../../src/lib/analytics", () => ({ ANALYTICS_EVENTS: {}, capture: () => true, errorCategory: () => "other", toCountBucket: () => "1-3" }));
mock.module("../../src/lib/analyticsOperation", () => ({ analyticsOperationGuard: () => () => false }));
console.error = () => {};
/** Autosave runs only where a test asks for it. */
let autosave: (() => void) | null = null;
globalThis.setTimeout = ((run: () => void) => { autosave = run; return 0; }) as unknown as typeof setTimeout;

const { useLightStore } = await import("../../src/stores/lightStore/lightStore");
const { useTokenStore } = await import("../../src/stores/tokenStore/tokenStore");
const store = useLightStore.getState;
const settle = async () => { for (let i = 0; i < 6; i++) await Promise.resolve(); };
const accept = async (call: number) => { calls[call].resolve(); await settle(); };
const refuse = async (call: number) => {
  calls[call].reject(new ConvexError({ kind: "RateLimited", retryAfter: 9000, message: "Too many changes at once." }));
  await settle();
};
const light = (id: string) => ({ id, type: "radial", x: 0, y: 0, radius: 10, color: "#ffffff", intensity: 1 });
const mirror = (id: string) => ({ id, x1: 0, y1: 0, x2: 1, y2: 1 });
const effect = (id: string) => ({ id, effectId: "effect", version: 1, x: 0, y: 0, radius: 100, rotation: 0, params: {} });
const content = (id: string) => ({ lights: [light(`${id}-light`)], mirrors: [mirror(`${id}-mirror`)], effects: [effect(`${id}-effect`)] });
const preset = (id: string) => ({ id, name: id, ...content(id) });
const load = (sceneId: string, ...ids: string[]) => {
  calls.length = toasts.length = 0;
  const { lights, mirrors, effects } = content("current");
  store().loadScene(sceneId, "dm", lights as never, mirrors, effects, [], [], ids.map(preset) as never);
};
/** Changes the scene, so each preset version can be told apart. */
const showLight = (id: string) => useLightStore.setState(content(id) as never);
/** Names each preset's version, and checks that all of its content is from that version. */
const version = ({ id, lights, mirrors, effects }: LightPreset) => {
  const name = lights[0].id.replace("-light", "");
  assert.deepEqual([mirrors?.[0]?.id, effects?.[0]?.id], [`${name}-mirror`, `${name}-effect`]);
  return `${id}:${name}`;
};
const shown = () => store().presets.map(version);
const [A, B, C] = ["a:a", "b:b", "c:c"];

// A refused new preset goes away, and the one that was active before is active again.
load("one", "a", "b");
store().loadPreset("a");
let id = store().savePreset("New");
assert.equal(store().activePresetId, id, "the new preset shows at once");
await refuse(0);
assert.deepEqual(shown(), [A, B]);
assert.equal(store().activePresetId, "a");
assert.equal(calls[0].name, "scenes:savePreset");
assert.equal(version(calls[0].args.preset!), `${id}:a`);
assert.deepEqual(toasts, ["Preset not saved. Too many changes at once."]);
assert.deepEqual(store().lights.map((entry) => entry.id), ["a-light"], "the scene itself stays as it is");

// The user's later choice of preset is kept.
store().savePreset("New");
store().loadPreset("b");
await refuse(1);
assert.deepEqual(shown(), [A, B]);
assert.equal(store().activePresetId, "b");

// If the earlier active preset is gone as well, none is active.
store().savePreset("New");
store().deletePreset("b");
await refuse(2);
await accept(3);
assert.deepEqual(shown(), [A]);
assert.equal(store().activePresetId, null);

// A refused update shows the stored version again.
load("one", "a", "b");
store().loadPreset("a");
showLight("edited");
store().updateSavedPreset("a");
assert.deepEqual(shown(), ["a:edited", B]);
assert.equal(calls[0].name, "scenes:savePreset");
assert.equal(version(calls[0].args.preset!), "a:edited");
await refuse(0);
assert.deepEqual(shown(), [A, B]);
assert.equal(store().activePresetId, "a");

// Of two updates, a refused older one leaves the newer; a refused newer one shows the older once stored.
showLight("first");
store().updateSavedPreset("a");
showLight("second");
store().updateSavedPreset("a");
await refuse(1);
assert.deepEqual(shown(), ["a:second", B]);
await accept(2);
showLight("third");
store().updateSavedPreset("a");
showLight("fourth");
store().updateSavedPreset("a");
await refuse(4);
assert.deepEqual(shown(), ["a:third", B]);
await accept(3);
showLight("fifth");
store().updateSavedPreset("a");
await refuse(5);
assert.deepEqual(shown(), ["a:third", B], "an accepted update is what a later refusal returns to");

// A new preset that was refused, but whose update was stored, exists. If both are refused, it does not.
load("one");
id = store().savePreset("New");
showLight("edited");
store().updateSavedPreset(id);
await refuse(0);
assert.deepEqual(shown(), [`${id}:edited`]);
assert.equal(store().activePresetId, id);
await accept(1);
assert.deepEqual(shown(), [`${id}:edited`]);
load("one");
id = store().savePreset("New");
store().updateSavedPreset(id);
await refuse(0);
await refuse(1);
assert.deepEqual(shown(), []);
assert.equal(store().activePresetId, null);

// The same goes for a new preset that was deleted again.
load("one");
store().deletePreset(store().savePreset("New"));
await refuse(0);
await refuse(1);
assert.deepEqual(shown(), []);
assert.equal(store().activePresetId, null);
// A refusal can arrive before the answers to older changes, which still apply in their order.
load("one");
id = store().savePreset("New");
for (const name of ["second", "third"]) { showLight(name); store().updateSavedPreset(id); }
await refuse(2);
assert.deepEqual(shown(), [`${id}:second`]);
await accept(0);
await accept(1);
assert.deepEqual(shown(), [`${id}:second`]);

// Refused deletes return in the stored order, and the active one is active again.
load("one", "a", "b", "c");
store().loadPreset("a");
store().deletePreset("a");
store().deletePreset("b");
assert.deepEqual(shown(), [C]);
assert.equal(store().activePresetId, null);
assert.deepEqual([calls[0].name, calls[0].args.presetId], ["scenes:deletePreset", "a"]);
await refuse(0);
assert.deepEqual(shown(), [A, C]);
assert.equal(store().activePresetId, "a");
await refuse(1);
assert.deepEqual(shown(), [A, B, C]);
assert.equal(store().activePresetId, "a", "a preset that was not active stays inactive");
assert.deepEqual(toasts, Array(2).fill("Preset not deleted. Too many changes at once."));
store().deletePreset("a");
store().loadPreset("c");
await refuse(2);
assert.equal(store().activePresetId, "c");
// It can be deleted again without reloading.
store().deletePreset("a");
await accept(3);
assert.deepEqual(shown(), [B, C]);
store().savePreset("New");
await refuse(4);
assert.deepEqual(shown(), [B, C], "an accepted delete stays deleted");

// Only the preset the scene still shows becomes active again, not one the user has moved on from.
load("one", "a", "b");
store().loadPreset("a");
store().deletePreset("a");
store().loadPreset("b");
store().deletePreset("b");
await refuse(0);
assert.equal(store().activePresetId, null);
await refuse(1);
assert.equal(store().activePresetId, "b");
store().updateSavedPreset("b");
store().loadPreset("a");
store().deletePreset("a");
await refuse(2);
assert.equal(store().activePresetId, null, "an update never changed the active preset");

// Any other failure is taken back as well.
load("one", "a");
store().savePreset("New");
store().deletePreset("a");
for (const call of calls) call.reject(new Error("Server Error"));
await settle();
assert.deepEqual(shown(), [A]);

// A refused scene is saved again once a preset was removed to make room for it.
load("one", "a", "b");
useTokenStore.setState({ tokens: [{ id: "added" }] as never });
sceneSaves.length = 0;
autosave!();
sceneSaves[0].reject(new ConvexError("This scene is too large to save.")); await settle();
assert.equal(store().saveStatus, "error");
autosave = null;
store().deletePreset("a");
await accept(0);
autosave!();
assert.deepEqual(sceneSaves[1]?.args.tokens, [{ id: "added" }]);
sceneSaves[1].resolve(); await settle();
assert.equal(store().saveStatus, "saved");
autosave = null;
store().deletePreset("b");
assert.equal(autosave, null, "presets are not part of an ordinary autosave");
await accept(1);

// Late answers do not reach another scene, or the same scene once it was loaded again.
for (const next of ["two", "one"]) {
  load("one", "a", "b");
  store().loadPreset("a");
  store().savePreset("New");
  store().updateSavedPreset("a");
  store().deletePreset("b");
  const late = calls.slice();
  load(next, "a", "c");
  const before = [store().presets, store().activePresetId];
  for (const call of late) call.reject(new Error("offline"));
  await settle();
  assert.deepEqual([store().presets, store().activePresetId], before);
  assert.equal(store().presets, before[0], "nothing was replaced");
  assert.equal(toasts.length, 3, "the user still hears about it");
}
for (const acceptLate of [true, false]) {
  load("one");
  store().savePreset("New");
  const [late] = calls;
  load("two", "c");
  if (acceptLate) { late.resolve(); await settle(); }
  showLight("edited");
  store().updateSavedPreset("c");
  await refuse(0);
  assert.deepEqual(shown(), [C], "a later refusal here does not bring in the other scene's preset");
}
console.log("Refused preset changes are taken back.");
process.exit(0);
