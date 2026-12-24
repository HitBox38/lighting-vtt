import { mock } from "bun:test";
import assert from "node:assert/strict";
import { ConvexError } from "convex/values";

// Separate process: the real stores and autosave run while the page moves between scenes and other pages.
type Save = { args: { id: string; tokens: { id: string }[] }; resolve: () => void; reject: (error: Error) => void };
const saves: Save[] = [];
const toasts: string[] = [];
const location = { href: "https://test.invalid/scene?id=one", search: "?id=one", host: "test.invalid" };
Object.assign(globalThis, {
  window: { location },
  BroadcastChannel: class { addEventListener() {} removeEventListener() {} postMessage() {} },
});
mock.module("../../src/lib/convex", () => ({ convexClient: {
  mutation: (_name: unknown, args: Save["args"]) => new Promise<void>((resolve, reject) => { saves.push({ args, resolve, reject }); }),
} }));
mock.module("sonner", () => ({ toast: { error: (message: string) => { toasts.push(message); } } }));
const events: string[] = [];
mock.module("../../src/lib/analytics", () => ({
  ANALYTICS_EVENTS: { SceneEditPersisted: "persisted", SceneAutosaveFailed: "failed", SceneAutosaveRecovered: "recovered" },
  capture: (event: string, properties: { scene_visit_id?: string }) => { events.push(`${event} ${properties.scene_visit_id}`); return true; },
  errorCategory: () => "other", toCountBucket: () => "1-3",
}));
mock.module("../../src/lib/analyticsOperation", () => ({ analyticsOperationGuard: () => () => true }));
console.error = () => {};

let now = 1_000_000;
Date.now = () => now;
const timers = new Map<number, { at: number; run: () => void }>();
let nextTimer = 0;
globalThis.setTimeout = ((run: () => void, delay = 0) => { timers.set(++nextTimer, { at: now + delay, run }); return nextTimer; }) as unknown as typeof setTimeout;
globalThis.clearTimeout = ((id: number) => { timers.delete(id); }) as unknown as typeof clearTimeout;
const settle = async () => { for (let i = 0; i < 6; i++) await Promise.resolve(); };
const advance = async (ms: number) => {
  const end = now + ms;
  for (;;) {
    const next = [...timers].filter(([, timer]) => timer.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
    if (!next) break;
    now = next[1].at;
    timers.delete(next[0]);
    next[1].run();
    await settle();
  }
  now = end;
};

const { setAnalyticsScene } = await import("../../src/lib/analyticsContext");
const { useLightStore } = await import("../../src/stores/lightStore/lightStore");
const { useTokenStore } = await import("../../src/stores/tokenStore/tokenStore");

let visits = 0;
const token = (id: string) => ({ id, templateId: "template", x: 0, y: 0, size: 22, hidden: false });
const edit = (...ids: string[]) => useTokenStore.setState({ tokens: ids.map(token) });
/** Mirrors ScenePage: a scene that is still in the store is shown again without loading it. */
const open = (id: string, stored: string[] = []) => {
  location.search = `?id=${id}`;
  location.href = `https://test.invalid/scene${location.search}`;
  setAnalyticsScene({ scene_id: id, role: "gm", scene_visit_id: `visit-${++visits}` });
  if (useLightStore.getState().sceneId === id) return;
  useLightStore.getState().loadScene(id, "dm", [], [], [], [], stored.map(token), []);
  useTokenStore.getState().loadSceneTokens([], stored.map(token));
};
const goToLibrary = () => {
  location.search = "";
  location.href = "https://test.invalid/library";
  setAnalyticsScene({});
};
const status = () => useLightStore.getState().saveStatus;
const sent = () => saves.map(({ args }) => [args.id, args.tokens.map((entry) => entry.id).join()]);
const tooLarge = () => new ConvexError("This scene is too large to save.");
const limited = (retryAfter: number) => new ConvexError({ kind: "RateLimited", retryAfter, message: "Too many changes at once." });

open("one");
await advance(5000);
assert.deepEqual(sent(), [], "opening a scene saves nothing");

const scenario = process.argv[2];
if (scenario === "library") {
  // An edit made just before leaving is still saved.
  edit("a");
  await advance(1000);
  goToLibrary();
  await advance(1000);
  assert.deepEqual(sent(), [["one", "a"]]);
  // Coming back while that save is on its way shows its real progress.
  open("one");
  assert.equal(status(), "saving");
  saves[0].resolve(); await settle();
  assert.equal(status(), "saved");
  await advance(2000);
  assert.equal(status(), "idle");
  // Undoing to what the scene looked like when it was first opened is a change to save.
  edit();
  await advance(2000);
  assert.deepEqual(sent().at(-1), ["one", ""]);
  saves[1].resolve(); await settle();
  // A save that finishes while away leaves no status behind, and nothing is sent twice.
  edit("b");
  await advance(2000);
  goToLibrary();
  saves[2].resolve(); await settle();
  await advance(5000);
  open("one");
  assert.equal(status(), "idle");
  await advance(5000);
  assert.equal(saves.length, 3);
  // A limited save is retried while away; another rejection is explained and still visible later.
  edit("c");
  await advance(2000);
  goToLibrary();
  saves[3].reject(limited(3000)); await settle();
  await advance(3000);
  assert.deepEqual(sent().at(-1), ["one", "c"]);
  assert.equal(saves.length, 5);
  assert.deepEqual(toasts, []);
  saves[4].reject(tooLarge()); await settle();
  assert.deepEqual(toasts, ["This scene is too large to save."]);
  open("one");
  assert.equal(status(), "error");
  edit("b");
  await advance(2000);
  assert.equal(status(), "idle", "undoing the rejected edit clears the error");
  assert.equal(saves.length, 5);
  assert.deepEqual(events, ["persisted visit-2"], "each visit reports only its own saves");
}

if (scenario === "another-scene") {
  // Opening another scene sends the waiting edit at once, with the first scene's own content.
  edit("a");
  goToLibrary();
  open("two", ["x"]);
  assert.deepEqual(sent(), [["one", "a"]]);
  assert.equal(status(), "idle");
  saves[0].resolve(); await settle();
  await advance(5000);
  assert.equal(saves.length, 1, "the new scene is unchanged");
  assert.equal(status(), "idle", "the first scene's result is not shown for this one");

  // Without a waiting edit there is nothing to send.
  open("one", ["a"]);
  open("two", ["x"]);
  await advance(5000);
  assert.equal(saves.length, 1);

  // An older save that is limited must not replace the newer edit sent when leaving.
  edit("x", "y");
  await advance(2000);
  edit("x", "z");
  open("one", ["a"]);
  assert.deepEqual(sent().slice(1), [["two", "x,y"], ["two", "x,z"]]);
  saves[1].reject(limited(3000)); saves[2].reject(limited(3000)); await settle();
  await advance(3000);
  assert.deepEqual(sent().slice(3), [["two", "x,z"]], "only the newest edit is retried");
  edit("b");
  await advance(2000);
  assert.equal(status(), "saving");
  saves[3].reject(tooLarge()); await settle();
  assert.deepEqual(toasts, ["Your last changes to the previous scene were not saved. This scene is too large to save."]);
  assert.equal(status(), "saving", "the current scene keeps its own status");
  saves[4].resolve(); await settle();
  assert.equal(status(), "saved");

  // A retry never overwrites a scene that was opened again.
  await advance(2000);
  edit("c");
  open("two", ["x"]);
  saves[5].reject(limited(3000)); await settle();
  open("one", ["b"]);
  await advance(10_000);
  assert.equal(saves.length, 6);
}

console.log(`${scenario} verified`);
process.exit(0);
