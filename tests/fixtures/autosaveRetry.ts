import { mock } from "bun:test";
import assert from "node:assert/strict";
import { ConvexError } from "convex/values";

type Save = { args: { tokens: object[] }; resolve: () => void; reject: (error: Error) => void };
const saves: Save[] = [];
const toasts: Array<{ message: string; id?: string }> = [];
mock.module("../../src/lib/convex", () => ({ convexClient: {
  mutation: (_name: unknown, args: Save["args"]) => new Promise<void>((resolve, reject) => { saves.push({ args, resolve, reject }); }),
} }));
mock.module("../../src/lib/analyticsContext", () => ({ getAnalyticsContext: () => ({ scene_visit_id: "visit" }) }));
mock.module("../../src/lib/analyticsOperation", () => ({ analyticsOperationGuard: () => () => false }));
mock.module("../../src/lib/analytics", () => ({ ANALYTICS_EVENTS: {}, capture: () => true, errorCategory: () => "other", toCountBucket: () => "1-3" }));
mock.module("sonner", () => ({ toast: {
  error: (message: string, options?: { id?: string }) => { toasts.push({ message, id: options?.id }); },
} }));

const { createScenePersister, persistPreset, removePersistedPreset } = await import("../../src/stores/lightStore/persistScene");

let now = 1_000_000;
Date.now = () => now;
const timers = new Map<number, { at: number; run: () => void }>();
let nextTimer = 0;
globalThis.setTimeout = ((run: () => void, delay = 0) => { timers.set(++nextTimer, { at: now + delay, run }); return nextTimer; }) as unknown as typeof setTimeout;
globalThis.clearTimeout = ((id: number) => { timers.delete(id); }) as unknown as typeof clearTimeout;
const settle = async () => { for (let i = 0; i < 6; i++) await Promise.resolve(); };
const advance = async (ms: number) => {
  now += ms;
  for (const [id, timer] of [...timers]) if (timer.at <= now) { timers.delete(id); timer.run(); }
  await settle();
};
const limited = (retryAfter: number) => new ConvexError({ kind: "RateLimited", name: "sceneEdit", retryAfter, message: "Too many changes at once. Try again in 9 seconds." });

const state = { sceneId: "scene", creatorId: "dm", lights: [], mirrors: [], effects: [], initialStateHash: "loaded", saveStatus: "idle" };
const tokens = { tokenTemplates: [], tokens: [{ id: "first" }] as object[] };
const lightStore = { getState: () => state, setState: (partial: object) => Object.assign(state, partial) };
const persist = createScenePersister(lightStore as never, { getState: () => tokens } as never);

// A limited save waits, then sends the newest state without another edit.
persist(); await advance(2000);
assert.equal(saves.length, 1);
saves[0].reject(limited(9000)); await settle();
assert.equal(state.saveStatus, "saving", "the change is still on its way");
await advance(8999);
assert.equal(saves.length, 1, "nothing is sent before the wait ends");
tokens.tokens = [{ id: "newest" }];
await advance(1);
assert.equal(saves.length, 2);
assert.deepEqual(saves[1].args.tokens, [{ id: "newest" }]);

// An edit made during the wait does not send early or lose the retry.
saves[1].reject(limited(9000)); await settle();
persist(); await advance(2000);
assert.equal(saves.length, 2);
await advance(7000);
assert.equal(saves.length, 3);
saves[2].resolve(); await settle();
assert.equal(state.saveStatus, "saved");
assert.equal(toasts.length, 0, "a wait that recovers by itself needs no message");
await advance(2000);
assert.equal(state.saveStatus, "idle");

// Returning to the saved state during a wait leaves nothing to send.
tokens.tokens = [{ id: "temporary" }];
persist(); await advance(2000);
saves[3].reject(limited(9000)); await settle();
tokens.tokens = [{ id: "newest" }];
await advance(9000);
assert.equal(saves.length, 4);
assert.equal(state.saveStatus, "idle");

// A size rejection is explained and is not retried until the next edit.
tokens.tokens = [{ id: "oversized" }];
persist(); await advance(2000);
saves[4].reject(new ConvexError("This scene is too large to save.")); await settle();
assert.equal(state.saveStatus, "error");
assert.deepEqual(toasts, [{ message: "This scene is too large to save.", id: "scene-save" }]);
await advance(600_000);
assert.equal(saves.length, 5);
tokens.tokens = [];
persist(); await advance(2000);
assert.equal(saves.length, 6);
saves[5].resolve(); await settle();
assert.equal(state.saveStatus, "saved");

// Presets report the reason too.
const preset = { id: "preset", name: "Preset", lights: [], mirrors: [], effects: [] };
persistPreset("scene", "dm", preset as never, "new", 1);
saves[6].reject(new ConvexError("This scene is too large to save.")); await settle();
assert.equal(toasts.at(-1)!.message, "Preset not saved. This scene is too large to save.");
persistPreset("scene", "dm", preset as never, "new", 1);
saves[7].reject(limited(9000)); await settle();
assert.equal(toasts.at(-1)!.message, "Preset not saved. Too many changes at once. Try again in 9 seconds.");
removePersistedPreset("scene", "dm", "preset");
saves[8].reject(new Error("[CONVEX M(scenes:deletePreset)] Server Error")); await settle();
assert.equal(toasts.at(-1)!.message, "Preset not deleted. Check your connection and try again.");
console.log("Autosave retry, size rejection and preset messages verified.");
