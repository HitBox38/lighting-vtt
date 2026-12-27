import { mock } from "bun:test";
import assert from "node:assert/strict";
import { ConvexError } from "convex/values";

// Separate process: the real stores and autosave run while the page moves between scenes and other pages.
type Item = { id: string };
type Save = { args: { id: string; lights: Item[]; mirrors: Item[]; tokenTemplates: Item[]; tokens: Item[] }; resolve: () => void; reject: (error: Error) => void };
const saves: Save[] = [];
const toasts: string[] = [];
const location = { href: "https://test.invalid/scene?id=one", search: "?id=one", host: "test.invalid" };
const listeners: Record<string, (event: { preventDefault: () => void }) => void> = {};
const addEventListener = (type: string, run: (typeof listeners)[string]) => { listeners[type] = run; };
const page = { visibilityState: "visible" };
const kept = new Map<string, string>();
Object.assign(globalThis, {
  addEventListener,
  ...(process.argv[2] === "reload" ? {
    document: page,
    sessionStorage: { getItem: (key: string) => kept.get(key) ?? null, setItem: (key: string, value: string) => { kept.set(key, value); }, removeItem: (key: string) => { kept.delete(key); } },
  } : {}),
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
// The page hook runs without a renderer: stores are read directly, and effects run and clean up as React would.
type Effect = { run: () => void | (() => void); deps: unknown[]; cleanUp?: void | (() => void) };
let mounted: Effect[] = [];
let rendered: Effect[] = [];
const react = { ...(await import("react")) };
const hooks = {
  useRef: (current: unknown) => ({ current }), useCallback: (run: unknown) => run, useDebugValue() {},
  useSyncExternalStore: (_subscribe: unknown, read: () => unknown) => read(),
  useEffect: (run: Effect["run"], deps: unknown[]) => { rendered.push({ run, deps }); },
};
/** Cleans up every effect with changed dependencies before running any of them again. */
const commit = () => {
  const previous = mounted;
  const changed = rendered.map(({ deps }, index) => !previous[index] || deps.some((dep, i) => dep !== previous[index].deps[i]));
  mounted = rendered.map((effect, index) => (changed[index] ? effect : previous[index]));
  changed.forEach((again, index) => { if (again) previous[index]?.cleanUp?.(); });
  for (const [index, effect] of mounted.entries()) if (changed[index]) effect.cleanUp = effect.run();
};
mock.module("react", () => ({ ...react, ...hooks, default: { ...react, ...hooks } }));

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
const { useLoadScene: loadScene } = await import("../../src/pages/ScenePage/hooks/useLoadScene");
const { useAutosavePage: trackPage } = await import("../../src/pages/ScenePage/hooks/useAutosavePage");

let visits = 0;
let isCreator = true;
const token = (id: string) => ({ id, templateId: "template", x: 0, y: 0, size: 22, hidden: false });
const edit = (...ids: string[]) => useTokenStore.setState({ tokens: ids.map(token) });
/** Each scene has its own light, mirror and template, so content saved under the wrong scene is noticed. */
const own = (id: string) => ({ lights: [{ id: `${id}-light` }], mirrors: [{ id: `${id}-mirror` }], tokenTemplates: [{ id: `${id}-template` }] });
const render = (scene: object | null | undefined, id: string) => {
  rendered = [];
  loadScene(scene as never, id);
  trackPage(id, isCreator && !!scene);
  commit();
};
/** Moves to a scene whose data has not arrived yet. */
const startOpening = (id: string) => {
  location.search = `?id=${id}`;
  location.href = `https://test.invalid/scene${location.search}`;
  setAnalyticsScene({ scene_id: id, role: "gm", scene_visit_id: `visit-${++visits}` });
  render(undefined, id);
};
const open = (id: string, stored: string[] = []) => {
  startOpening(id);
  render({ creatorId: "dm", isCreator: true, ...own(id), tokens: stored.map(token) }, id);
};
const goToLibrary = () => {
  for (const { cleanUp } of mounted) cleanUp?.();
  mounted = [];
  location.search = "";
  location.href = "https://test.invalid/library";
  setAnalyticsScene({});
};
const status = () => useLightStore.getState().saveStatus;
const sent = () => saves.map(({ args }) => {
  assert.deepEqual({ lights: args.lights, mirrors: args.mirrors, tokenTemplates: args.tokenTemplates }, own(args.id));
  return [args.id, args.tokens.map((entry) => entry.id).join()];
});
const tooLarge = () => new ConvexError("This scene is too large to save.");
const notSaved = "Your last changes to the previous scene were not saved.";
const limited = (retryAfter: number) => new ConvexError({ kind: "RateLimited", retryAfter, message: "Too many changes at once." });

open("one");
await advance(5000);
assert.deepEqual(sent(), [], "opening a scene saves nothing");

const scenario = process.argv[2];
if (scenario === "library") {
  // An edit made just before leaving is saved as the page closes, before players can move tokens unseen.
  edit("a");
  await advance(1000);
  goToLibrary();
  assert.deepEqual(sent(), [["one", "a"]]);
  await advance(5000);
  assert.equal(saves.length, 1);
  // Coming back while that save is on its way shows its real progress.
  open("one");
  assert.equal(status(), "saving");
  // "Saved" stays its full two seconds, also when an edit is undone meanwhile.
  edit("b");
  edit("a");
  await advance(1500);
  saves[0].resolve(); await settle();
  assert.equal(status(), "saved");
  await advance(500);
  assert.equal(status(), "saved");
  await advance(1500);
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
  assert.deepEqual(toasts, [`${notSaved} This scene is too large to save.`]);
  open("one");
  assert.equal(status(), "error");
  edit("b");
  await advance(2000);
  assert.equal(status(), "idle", "undoing the rejected edit clears the error");
  assert.equal(saves.length, 5);
  assert.deepEqual(events, ["persisted visit-2"], "each visit reports only its own saves");
}

if (scenario === "reload") {
  /** True when the browser would ask before it leaves. */
  const reload = () => {
    let asks = false;
    listeners.beforeunload({ preventDefault: () => { asks = true; } });
    return asks;
  };
  assert.equal(reload(), false, "nothing changed, so nothing is asked");
  // The edit is sent at once, and the browser asks until it has arrived.
  edit("a");
  await advance(1000);
  assert.equal(reload(), true);
  assert.deepEqual(sent(), [["one", "a"]]);
  assert.equal(reload(), true);
  saves[0].resolve(); await settle();
  assert.equal(reload(), false);
  await advance(5000);
  assert.equal(saves.length, 1, "nothing is sent twice");
  // An edit that was undone leaves nothing to save.
  edit("b"); edit("a");
  assert.equal(reload(), false);
  // Phones hide a page before they close it, and ask nothing.
  edit("c");
  page.visibilityState = "hidden"; listeners.visibilitychange({ preventDefault() {} });
  assert.deepEqual(sent().at(-1), ["one", "c"]);
  // The server's limit is respected, also while leaving.
  saves[1].reject(limited(3000)); await settle();
  assert.equal(reload(), true);
  assert.equal(saves.length, 2);
  await advance(3000);
  assert.deepEqual(sent().at(-1), ["one", "c"]);
  assert.equal(saves.length, 3);
  // A rejected edit is not saved either.
  saves[2].reject(tooLarge()); await settle();
  assert.equal(reload(), true);

  // The page goes away without an answer. The next one shows the edit again and saves it, together with what changed elsewhere.
  const nextPage = (stored: string[]) => {
    useLightStore.setState({ sceneId: null, creatorId: null, initialStateHash: null } as never);
    useTokenStore.setState({ tokens: [] });
    open("one", stored);
    return useTokenStore.getState().tokens.map(({ id }) => id).join();
  };
  edit("a", "kept");
  await advance(1000);
  reload();
  assert.equal(saves.length, 4);
  assert.equal(nextPage(["a", "elsewhere"]), "a,kept,elsewhere");
  await advance(2000);
  assert.deepEqual(sent().at(-1), ["one", "a,kept,elsewhere"]);
  assert.equal(saves.length, 5);
  // Once saved, a later reload brings nothing back.
  page.visibilityState = "hidden"; listeners.visibilitychange({ preventDefault() {} });
  saves[4].resolve(); await settle();
  assert.equal(nextPage(["a"]), "a");
  // The save did arrive after all: nothing changes and nothing is sent.
  edit("a", "late");
  reload();
  const count = saves.length;
  assert.equal(nextPage(["a", "late"]), "a,late");
  await advance(5000);
  assert.equal(saves.length, count);
  // Another account in the same tab does not get it.
  edit("a", "late", "private");
  reload();
  const [[key, value]] = [...kept];
  kept.set(key, value.replace('"creatorId":"dm"', '"creatorId":"someone-else"'));
  assert.equal(nextPage(["a", "late"]), "a,late");
  assert.equal(kept.size, 0);
}

if (scenario === "another-scene") {
  // Opening another scene sends the waiting edit at once, with the first scene's own content.
  edit("a");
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
  assert.deepEqual(toasts, [`${notSaved} This scene is too large to save.`]);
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

  // The same goes when that visit is over again before the retry is due.
  edit("d");
  open("two", ["x"]);
  saves[6].reject(limited(3000)); await settle();
  open("one", ["b"]);
  open("two", ["x"]);
  await advance(10_000);
  assert.equal(saves.length, 7);
}

if (scenario === "loading") {
  // The edit is saved on the way out, not once the next scene has arrived.
  edit("a");
  await advance(500);
  startOpening("two");
  assert.deepEqual(sent(), [["one", "a"]]);
  saves[0].resolve(); await settle();
  open("two", ["x"]);
  await advance(5000);
  assert.equal(saves.length, 1, "it is not sent twice");

  // That also holds when the next scene turns out to be unavailable.
  edit("y");
  startOpening("gone");
  render(null, "gone");
  assert.deepEqual(sent().slice(1), [["two", "y"]]);
  saves[1].reject(new Error("offline")); await settle();
  assert.deepEqual(toasts, [`${notSaved} Check your connection and try again.`]);
  goToLibrary();
  await advance(5000);
  assert.equal(saves.length, 2);
}

if (scenario === "failure") {
  // On the scene itself the save status shows an unexpected failure.
  edit("a");
  await advance(2000);
  saves[0].reject(new Error("offline")); await settle();
  assert.equal(status(), "error");
  assert.deepEqual(toasts, []);
  // Anywhere else nothing shows that status, so a message is needed.
  for (const leave of [goToLibrary, () => open("two")]) {
    open("one");
    edit(`${saves.length}`);
    leave();
    toasts.length = 0;
    saves.at(-1)!.reject(new Error("offline")); await settle();
    assert.deepEqual(toasts, [`${notSaved} Check your connection and try again.`]);
  }
  // Back on the scene before the answer, the status is enough again.
  open("one");
  edit("b");
  goToLibrary();
  open("one");
  toasts.length = 0;
  saves.at(-1)!.reject(new Error("offline")); await settle();
  assert.equal(status(), "error");
  assert.deepEqual(toasts, []);
  // While the scene is still loading, the page does not show the status yet.
  edit("c");
  goToLibrary();
  startOpening("one");
  saves.at(-1)!.reject(new Error("offline")); await settle();
  assert.deepEqual(toasts, [`${notSaved} Check your connection and try again.`]);
}

if (scenario === "not-the-creator") {
  // Signing out: the waiting edit can no longer be saved, and nothing is sent for the account that left.
  edit("a");
  useLightStore.setState({ creatorId: null });
  edit("b");
  await advance(5000);
  assert.deepEqual(sent(), []);
  assert.equal(status(), "idle");

  // A player's stores follow the DM's changes. Leaving neither sends those nor reports them as the player's own.
  isCreator = false;
  open("two");
  edit("x");
  goToLibrary();
  assert.deepEqual(sent(), []);
  await advance(2000);
  for (const save of saves) save.reject(new Error("Not authenticated"));
  await settle();
  assert.deepEqual(toasts, []);
}

if (scenario === "limited") {
  // A wait that is already running is kept when the page closes.
  edit("a");
  await advance(2000);
  saves[0].reject(limited(5000)); await settle();
  goToLibrary();
  await advance(4999);
  assert.equal(saves.length, 1);
  await advance(1);
  assert.deepEqual(sent().slice(1), [["one", "a"]]);
  saves[1].resolve(); await settle();

  // A retry never replaces a newer save made during a later visit to the same scene.
  open("one");
  edit("b");
  open("two");
  open("one", ["b"]);
  edit("c");
  open("two");
  assert.deepEqual(sent().slice(2), [["one", "b"], ["one", "c"]]);
  saves[2].reject(limited(3000)); saves[3].resolve(); await settle();
  await advance(10_000);
  assert.equal(saves.length, 4);

  // The server refuses everything until the wait ends, so leaving during it sends nothing early.
  open("one", ["c"]);
  edit("d");
  await advance(2000);
  saves[4].reject(limited(3000)); await settle();
  edit("e");
  await advance(500);
  open("two");
  // The limit counts all of the DM's scenes, so the next one waits as well, but no longer than that.
  edit("x");
  goToLibrary();
  await advance(2499);
  assert.equal(saves.length, 5);
  await advance(1);
  assert.deepEqual(sent().slice(5).sort(), [["one", "e"], ["two", "x"]]);
  for (const save of saves.slice(5)) save.resolve();
  await settle();

  // A retry from another page follows the server's wait, not the longer pause between edits.
  open("two");
  edit("y");
  goToLibrary();
  saves[7].reject(limited(500)); await settle();
  await advance(500);
  assert.deepEqual(sent().slice(8), [["two", "y"]]);
  // It counts for no visit, also while the page is already opening another scene.
  events.length = 0;
  startOpening("one");
  saves[8].reject(limited(500)); await settle();
  await advance(500);
  assert.deepEqual(sent().slice(9), [["two", "y"]]);
  saves[9].resolve(); await settle();
  assert.deepEqual(events, []);

  // Opening the scene again cancels an edit that is still waiting to be sent.
  open("one", ["e"]);
  edit("f");
  await advance(2000);
  saves[10].reject(limited(3000)); await settle();
  open("two");
  open("one", ["e"]);
  open("two");
  await advance(10_000);
  assert.equal(saves.length, 11);
  assert.deepEqual(toasts, []);
}

if (scenario === "undo") {
  // Undoing an edit while its save is on its way is a change too.
  edit("a");
  await advance(2000);
  edit();
  open("two");
  assert.deepEqual(sent(), [["one", "a"], ["one", ""]]);
  saves[0].resolve(); saves[1].resolve(); await settle();

  // A limited undo still counts as a change while the older save has no result.
  open("one");
  edit("b");
  await advance(2000);
  edit();
  await advance(2000);
  saves[3].reject(limited(3000)); await settle();
  open("two");
  assert.equal(saves.length, 4, "the wait still applies");
  await advance(3000);
  assert.deepEqual(sent().slice(2), [["one", "b"], ["one", ""], ["one", ""]]);
  saves[2].resolve(); saves[4].resolve(); await settle();

  // Undoing a rejected edit ends that failure, so the next save is not a recovery.
  events.length = 0;
  edit("big");
  await advance(2000);
  saves[5].reject(tooLarge()); await settle();
  edit();
  await advance(2000);
  edit("c");
  await advance(2000);
  saves[6].resolve(); await settle();
  assert.deepEqual(events.map((event) => event.split(" ")[0]), ["failed", "persisted"]);
}

console.log(`${scenario} verified`);
process.exit(0);
