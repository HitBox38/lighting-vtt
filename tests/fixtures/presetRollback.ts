import { mock } from "bun:test";
import assert from "node:assert/strict";
import { ConvexError } from "convex/values";
import { getFunctionName, type FunctionReference } from "convex/server";

// Separate process: the real stores run against a backend that answers when told to.
type Call = { name: string; resolve: () => void; reject: (error: Error) => void };
const calls: Call[] = [];
const toasts: string[] = [];
Object.assign(globalThis, {
  window: { location: { href: "https://test.invalid/scene", search: "", host: "test.invalid" } },
  BroadcastChannel: class { addEventListener() {} removeEventListener() {} postMessage() {} },
});
mock.module("../../src/lib/convex", () => ({ convexClient: {
  mutation: (name: FunctionReference<"mutation">) => new Promise<void>((resolve, reject) => { calls.push({ name: getFunctionName(name), resolve, reject }); }),
} }));
mock.module("sonner", () => ({ toast: { error: (message: string) => { toasts.push(message); } } }));
mock.module("../../src/lib/analytics", () => ({ ANALYTICS_EVENTS: {}, capture: () => true, errorCategory: () => "other", toCountBucket: () => "1-3" }));
mock.module("../../src/lib/analyticsOperation", () => ({ analyticsOperationGuard: () => () => true }));
console.error = () => {};
// Autosave is not under test, and its timer must not add calls.
globalThis.setTimeout = (() => 0) as unknown as typeof setTimeout;

const { useLightStore } = await import("../../src/stores/lightStore/lightStore");
const store = useLightStore.getState;
const settle = async () => { for (let i = 0; i < 6; i++) await Promise.resolve(); };
const accept = async (call: number) => { calls[call].resolve(); await settle(); };
const refuse = async (call: number) => {
  calls[call].reject(new ConvexError({ kind: "RateLimited", retryAfter: 9000, message: "Too many changes at once." }));
  await settle();
};
const light = (id: string) => ({ id, type: "radial", x: 0, y: 0, radius: 10, color: "#ffffff", intensity: 1 });
const preset = (id: string) => ({ id, name: id, lights: [light(`${id}-light`)], mirrors: [], effects: [] });
const load = (sceneId: string, ...ids: string[]) => {
  calls.length = toasts.length = 0;
  store().loadScene(sceneId, "dm", [light("current")] as never, [], [], [], [], ids.map(preset) as never);
};
/** Moves on to different lights, so each preset version can be told apart. */
const showLight = (id: string) => useLightStore.setState({ lights: [light(id)] as never });
const shown = () => store().presets.map(({ id, lights }) => `${id}:${lights[0].id}`);
const [A, B, C] = ["a:a-light", "b:b-light", "c:c-light"];

// A refused new preset goes away, and the one that was active before is active again.
load("one", "a", "b");
store().loadPreset("a");
let id = store().savePreset("New");
assert.equal(store().activePresetId, id, "the new preset shows at once");
await refuse(0);
assert.deepEqual(shown(), [A, B]);
assert.equal(store().activePresetId, "a");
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
await accept(3);
await refuse(2);
assert.deepEqual(shown(), [A]);
assert.equal(store().activePresetId, null);

// A refused update shows the stored version again.
load("one", "a", "b");
store().loadPreset("a");
showLight("edited");
store().updateSavedPreset("a");
assert.deepEqual(shown(), ["a:edited", B]);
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

// Refused deletes return in the stored order, and the active one is active again.
load("one", "a", "b", "c");
store().loadPreset("a");
store().deletePreset("a");
store().deletePreset("b");
assert.deepEqual(shown(), [C]);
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
assert.ok(calls.every((call) => call.name.startsWith("scenes:")));
console.log("Refused preset changes are taken back.");
process.exit(0);
