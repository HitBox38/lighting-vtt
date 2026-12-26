import { mock } from "bun:test";
import assert from "node:assert/strict";
import { ConvexError } from "convex/values";

type Save = { args: { lights: object[]; tokens: object[] }; resolve: () => void; reject: (error: Error) => void };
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

const { computeStateHash } = await import("../../src/stores/lightStore/helpers");
const { acceptServerMoves, createScenePersister, persistPreset, removePersistedPreset, trackScenePage } = await import("../../src/stores/lightStore/persistScene");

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

const state = { sceneId: "scene", creatorId: "dm", lights: [] as object[], mirrors: [], effects: [], initialStateHash: "loaded", saveStatus: "idle" };
const tokens = { tokenTemplates: [], tokens: [{ id: "first" }] as object[] };
const lightStore = { getState: () => state, setState: (partial: object) => Object.assign(state, partial) };
const persist = createScenePersister(lightStore as never, { getState: () => ({ ...tokens, updateTokenInstance: (id: string, partial: object) => {
  tokens.tokens = tokens.tokens.map((token) => (token as { id: string }).id === id ? { ...token, ...partial } : token);
  persist();
} }) } as never);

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

// Undoing a rejected edit matches the saved scene again, so the error goes away without a save.
tokens.tokens = [{ id: "oversized" }];
persist(); await advance(2000);
assert.equal(state.saveStatus, "saving");
saves[6].reject(new ConvexError("This scene is too large to save.")); await settle();
assert.equal(state.saveStatus, "error");
tokens.tokens = [];
persist(); await advance(2000);
assert.equal(saves.length, 7);
assert.equal(state.saveStatus, "idle");

// "Saved" from one save does not end the next save's "saving" early, even when that one has to wait.
tokens.tokens = [{ id: "a" }];
persist(); await advance(2000);
tokens.tokens = [{ id: "b" }];
persist(); await advance(1000);
saves[7].resolve(); await settle();
assert.equal(state.saveStatus, "saved");
await advance(1000);
assert.equal(state.saveStatus, "saving");
await advance(1000);
assert.equal(state.saveStatus, "saving", "the earlier timer is gone");
saves[8].reject(limited(9000)); await settle();
await advance(8999);
assert.equal(state.saveStatus, "saving");
await advance(1);
saves[9].resolve(); await settle();
assert.equal(state.saveStatus, "saved");
await advance(2000);
assert.equal(state.saveStatus, "idle");

// With two saves on their way, only the newest decides the status.
for (const outcome of ["resolve", "limit", "reject"] as const) {
  const toastCount = toasts.length;
  const first = saves.length;
  tokens.tokens = [{ id: `${outcome}-1` }];
  persist(); await advance(2000);
  tokens.tokens = [{ id: `${outcome}-2` }];
  persist(); await advance(2000);
  assert.equal(saves.length, first + 2);
  if (outcome === "resolve") saves[first].resolve();
  else saves[first].reject(outcome === "limit" ? limited(9000) : new ConvexError("This scene is too large to save."));
  await settle(); await advance(2000);
  assert.equal(state.saveStatus, "saving");
  saves[first + 1].resolve(); await settle();
  assert.equal(state.saveStatus, "saved");
  await advance(20_000);
  assert.equal(state.saveStatus, "idle");
  assert.equal(saves.length, first + 2, "nothing is left to send");
  assert.equal(toasts.length, toastCount);
}

// Undoing an edit while its save is still on its way sends the undone state too.
tokens.tokens = [{ id: "slow" }];
persist(); await advance(2000);
const slow = saves.length - 1;
persist(); await advance(2000);
assert.equal(saves.length, slow + 1, "the same state is not sent twice");
tokens.tokens = [{ id: "reject-2" }];
persist(); await advance(2000);
assert.deepEqual(saves[slow + 1]?.args.tokens, [{ id: "reject-2" }]);
saves[slow].resolve(); saves[slow + 1].resolve(); await settle();
assert.equal(state.saveStatus, "saved");

// An older save that succeeds is remembered even when the newest one is rejected.
tokens.tokens = [{ id: "older" }];
persist(); await advance(2000);
tokens.tokens = [{ id: "newer" }];
persist(); await advance(2000);
saves.at(-2)!.resolve(); await settle();
saves.at(-1)!.reject(new ConvexError("This scene is too large to save.")); await settle();
assert.equal(state.saveStatus, "error");
let sent = saves.length;
tokens.tokens = [{ id: "older" }];
persist(); await advance(2000);
assert.equal(state.saveStatus, "idle");
assert.equal(saves.length, sent, "the older save already stored this");

// A limited undo is still sent when the older save's result arrives only after the wait.
tokens.tokens = [{ id: "overtaken" }];
persist(); await advance(2000);
tokens.tokens = [{ id: "older" }];
persist(); await advance(2000);
sent = saves.length;
saves.at(-1)!.reject(limited(3000)); await settle();
await advance(3000);
saves[sent - 2].resolve(); await settle();
await advance(2000);
assert.equal(saves.length, sent + 1);
assert.deepEqual(saves.at(-1)!.args.tokens, [{ id: "older" }]);
saves.at(-1)!.resolve(); await settle();
assert.equal(state.saveStatus, "saved");

// Another scene starts with a clean status, and the previous scene's timers and results do not reach it.
state.sceneId = "second";
tokens.tokens = [{ id: "loaded" }];
state.initialStateHash = computeStateHash([], [], [], [], tokens.tokens as never);
sent = saves.length;
persist();
assert.equal(state.saveStatus, "idle");
await advance(2000);
assert.equal(saves.length, sent, "opening a scene does not save it");
tokens.tokens = [{ id: "first-edit" }];
persist(); await advance(2000);
saves.at(-1)!.reject(new ConvexError("This scene is too large to save.")); await settle();
assert.equal(state.saveStatus, "error");
tokens.tokens = [{ id: "loaded" }];
persist(); await advance(2000);
assert.equal(state.saveStatus, "idle", "undoing a rejected first edit clears the error");
assert.equal(saves.length, sent + 1);
tokens.tokens = [{ id: "first-edit" }];
persist(); await advance(2000);
saves.at(-1)!.resolve(); await settle();
tokens.tokens = [{ id: "loaded" }];
persist(); await advance(2000);
assert.equal(saves.length, sent + 3, "the loaded state is saved once another state was stored");
assert.equal(state.saveStatus, "saving");
saves.at(-1)!.reject(new ConvexError("This scene is too large to save.")); await settle();
assert.equal(state.saveStatus, "error");
state.sceneId = "third";
state.initialStateHash = "loaded";
persist();
assert.equal(state.saveStatus, "idle");
await advance(2000);
const leaving = saves.at(-1)!;
state.sceneId = "scene";
persist();
assert.equal(state.saveStatus, "idle");
leaving.resolve(); await settle();
assert.equal(state.saveStatus, "idle");
sent = saves.length;
await advance(2000);
assert.equal(saves.length, sent + 1, "a save left behind does not hold back this scene");
saves.at(-1)!.resolve(); await settle();
await advance(2000);
assert.equal(state.saveStatus, "idle");

// A player's move is saved already, so it is not saved again, not even when the page closes.
const at = (x: number) => [{ id: "hero", x, y: 0 }];
const editLights = (id: string) => { state.lights = [{ id }]; persist(); };
state.sceneId = "table";
tokens.tokens = at(0);
state.initialStateHash = computeStateHash([], [], [], [], tokens.tokens as never);
persist(); await advance(2000);
sent = saves.length;
acceptServerMoves(at(1) as never); await advance(2000);
assert.deepEqual(tokens.tokens, at(1));
acceptServerMoves(at(2) as never);
trackScenePage("table")();
await advance(20_000);
assert.equal(saves.length, sent, "a player's move causes no save");
trackScenePage("table");

// A DM edit that waits is still saved, together with the player's move.
editLights("waiting"); await advance(1000);
acceptServerMoves(at(3) as never); await advance(2000);
assert.equal(saves.length, sent + 1);
assert.deepEqual([saves.at(-1)!.args.lights, saves.at(-1)!.args.tokens], [[{ id: "waiting" }], at(3)]);
saves.at(-1)!.resolve(); await settle();

// A save on its way can reach the server after the player's move and undo it there; the move is then sent again.
editLights("in-flight"); await advance(2000);
acceptServerMoves(at(4) as never); await advance(100);
saves.at(-1)!.resolve();
acceptServerMoves(at(3) as never); await settle();
assert.deepEqual(tokens.tokens, at(4), "the DM's own save coming back does not undo the move");
await advance(2000);
assert.equal(saves.length, sent + 3);
assert.deepEqual([saves.at(-1)!.args.lights, saves.at(-1)!.args.tokens], [[{ id: "in-flight" }], at(4)]);
saves.at(-1)!.resolve(); await settle(); await advance(2000);

// A rejected edit is not taken for saved, and is tried again.
editLights("rejected"); await advance(2000);
saves.at(-1)!.reject(new ConvexError("This scene is too large to save.")); await settle();
acceptServerMoves(at(5) as never); await advance(2000);
assert.equal(saves.length, sent + 5);
assert.deepEqual([saves.at(-1)!.args.lights, saves.at(-1)!.args.tokens], [[{ id: "rejected" }], at(5)]);
saves.at(-1)!.resolve(); await settle(); await advance(2000);

// The DM drags the token on while the save of an earlier spot comes back.
tokens.tokens = at(6); persist(); await advance(2000);
tokens.tokens = at(7); persist();
acceptServerMoves(at(6) as never);
saves.at(-1)!.resolve(); await settle(); await advance(2000);
assert.deepEqual(saves.at(-1)!.args.tokens, at(7), "the later spot is kept and saved");
saves.at(-1)!.resolve(); await settle(); await advance(2000);
state.lights = [];

// Presets report the reason too.
const presetSaves = saves.length;
const preset = { id: "preset", name: "Preset", lights: [], mirrors: [], effects: [] };
persistPreset("scene", "dm", preset as never, "new", 1);
saves[presetSaves].reject(new ConvexError("This scene is too large to save.")); await settle();
assert.equal(toasts.at(-1)!.message, "Preset not saved. This scene is too large to save.");
persistPreset("scene", "dm", preset as never, "new", 1);
saves[presetSaves + 1].reject(limited(9000)); await settle();
assert.equal(toasts.at(-1)!.message, "Preset not saved. Too many changes at once. Try again in 9 seconds.");
removePersistedPreset("scene", "dm", "preset");
saves[presetSaves + 2].reject(new Error("[CONVEX M(scenes:deletePreset)] Server Error")); await settle();
assert.equal(toasts.at(-1)!.message, "Preset not deleted. Check your connection and try again.");
console.log("Autosave retry, size rejection and preset messages verified.");
