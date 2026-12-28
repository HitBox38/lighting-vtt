import { mock } from "bun:test";
import assert from "node:assert/strict";
import type { Root } from "react-dom/client";
import type { Doc } from "../../convex/_generated/dataModel";

// Separate process: the real hooks and stores run in React against a minimal page and a recorded backend.
const scenario = process.argv[2];
const document = { nodeType: 9, addEventListener() {}, removeEventListener() {}, activeElement: null };
const createContainer = () => ({ nodeType: 1, nodeName: "DIV", tagName: "DIV", ownerDocument: document, addEventListener() {}, removeEventListener() {} });
Object.assign(globalThis, {
  document,
  window: Object.assign(globalThis, { document, HTMLIFrameElement: class {}, location: new URL(`https://test.invalid/scene?id=s${scenario === "player" ? "&isGM=false" : ""}`) }),
  BroadcastChannel: class { addEventListener() {} removeEventListener() {} postMessage() {} },
});
const realSetTimeout = globalThis.setTimeout;
globalThis.setTimeout = ((fn: () => void, ms = 0) => realSetTimeout(fn, Math.min(ms, 10))) as typeof setTimeout;
const settle = () => new Promise((done) => realSetTimeout(done, 60));

type SavedScene = { tokens: Array<Record<string, unknown>> };
const saves: SavedScene[] = [];
const toasts: string[] = [];
const toastIds: Array<string | undefined> = [];
const moves: Array<Record<string, unknown>> = [];
let moveError: Error | null = null;
mock.module("../../src/lib/convex", () => ({ convexClient: {
  mutation: async (_name: unknown, args: SavedScene) => { saves.push(args); },
} }));
mock.module("convex/react", () => ({
  useMutation: () => async (args: Record<string, unknown>) => { moves.push(args); if (moveError) throw moveError; },
}));
mock.module("@posthog/react", () => ({ usePostHog: () => ({ capture() {} }) }));
mock.module("sonner", () => ({ toast: { error(message: string, options?: { id?: string }) {
  toasts.push(message);
  toastIds.push(options?.id);
} } }));
const warn = console.warn;
console.warn = () => {};

const { createElement, useEffect } = await import("react");
const { createRoot } = await import("react-dom/client");
const { ConvexError } = await import("convex/values");
const { MAX_TOKEN_COORDINATE } = await import("../../shared/index");
const { useLoadScene } = await import("../../src/pages/ScenePage/hooks/useLoadScene");
const { usePlayerTokenPositions } = await import("../../src/pages/ScenePage/hooks/usePlayerTokenPositions");
const { useSyncedSceneState } = await import("../../src/pages/ScenePage/hooks/useSyncedSceneState");
const { useRemoteTokenMove } = await import("../../src/components/templates/GameCanvas/hooks/useRemoteTokenMove");
const { useLightStore } = await import("../../src/stores/lightStore/lightStore");
const { useTokenStore } = await import("../../src/stores/tokenStore/tokenStore");
console.warn = warn;

const unusable = [NaN, Infinity, -Infinity, MAX_TOKEN_COORDINATE + 1, -Number.MAX_VALUE];
const healed = { x: 100, y: 100 };
const token = (id = "hero") => {
  const { x, y } = useTokenStore.getState().tokens.find((candidate) => candidate.id === id)!;
  return { x, y };
};
let version = 0;
const makeScene = (x: number, y: number) => ({
  _id: "s", creatorId: "dm", isCreator: true, lights: [], mirrors: [], effects: [], presets: [], tokenTemplates: [], updatedAt: ++version,
  players: [{ id: "player", playerName: "Player", characterName: "Hero", tokenInstanceIds: ["hero"] }],
  tokens: [{ id: "hero", templateId: "template", x, y, size: 22, hidden: false }, { id: "other", templateId: "template", x: -30, y: 40 }],
}) as unknown as Doc<"scenes">;

let renders = 0;
let moveToken: ReturnType<typeof useRemoteTokenMove>;
const errors: unknown[] = [];
function Scene({ scene, isGM }: { scene: Doc<"scenes">; isGM: boolean }) {
  const { sceneLoaded, lastAppliedUpdatedAtRef } = useLoadScene(scene, scene._id);
  useSyncedSceneState({ scene, sceneLoaded, isNonGMView: !isGM, lastAppliedUpdatedAtRef });
  usePlayerTokenPositions({ scene, sceneLoaded, isGM, isRemotePlayer: !isGM });
  const move = useRemoteTokenMove("s", "player");
  useEffect(() => {
    renders++;
    moveToken = move;
  });
  return null;
}
let mounted: Root | null = null;
function open(isGM = true) {
  mounted?.unmount();
  useLightStore.setState({ sceneId: null });
  useTokenStore.setState({ tokens: [] });
  const root = createRoot(createContainer() as unknown as Element, { onUncaughtError: (error) => { errors.push(error); } });
  mounted = root;
  return async (scene: Doc<"scenes">) => {
    renders = 0;
    root.render(createElement(Scene, { scene, isGM }));
    // A cold start can take longer than the settling time.
    for (let i = 0; i < 100 && renders === 0; i++) await new Promise((done) => realSetTimeout(done, 20));
    await settle();
    assert.deepEqual(errors, [], "the scene stays open");
    assert.ok(renders < 10, "updates settle instead of looping");
  };
}

if (scenario === "load") {
  for (const value of unusable) {
    for (const [x, y] of [[value, 5], [5, value]]) {
      const render = open();
      const scene = makeScene(x, y);
      await render(scene);
      assert.deepEqual(token(), healed, "an unusable stored position opens at a visible spot");
      assert.deepEqual(token("other"), { x: -30, y: 40 }, "valid tokens are untouched");
      await render({ ...scene, dmLastSeen: 1 });
      assert.deepEqual(token(), healed, "later scene updates do not bring it back");
      const store = useTokenStore.getState();
      store.updateTokenInstance("hero", { hidden: true });
      store.setInitiative("hero", 12);
      store.rollInitiative("hero");
      store.updateTokenInstance("hero", { x: 7, y: 8 });
      assert.deepEqual(token(), { x: 7, y: 8 }, "the token can be edited and moved again");
    }
  }
}

if (scenario === "live") {
  const render = open();
  await render(makeScene(10, 20));
  for (const value of unusable) {
    await render(makeScene(value, 20));
    await render(makeScene(10, value));
    assert.deepEqual(token(), { x: 10, y: 20 }, "an unusable update keeps the last good position");
  }
  await render(makeScene(-60, 70));
  assert.deepEqual(token(), { x: -60, y: 70 }, "valid moves still arrive");
  const store = useTokenStore.getState();
  const templateId = store.addTokenTemplate({ name: "Hero", imageUrl: "https://test.invalid/hero.png", imageKey: "hero", borderColor: "#ffffff" });
  const count = useTokenStore.getState().tokens.length;
  for (const value of unusable) {
    assert.equal(store.addTokenInstance(templateId, value, 5), "", "a token cannot be placed at an unusable position");
    assert.equal(store.addTokenInstance(templateId, 5, value), "");
  }
  assert.equal(useTokenStore.getState().tokens.length, count);
  assert.notEqual(store.addTokenInstance(templateId, MAX_TOKEN_COORDINATE, -MAX_TOKEN_COORDINATE), "");
}

if (scenario === "autosave") {
  const render = open();
  await render(makeScene(NaN, 5));
  assert.equal(saves.length, 0, "opening a scene does not save it");
  useTokenStore.getState().updateTokenInstance("other", { x: 1, y: 2 });
  await render(makeScene(NaN, 5));
  assert.equal(saves.length, 1);
  assert.deepEqual(saves[0].tokens.map(({ x, y }) => ({ x, y })), [healed, { x: 1, y: 2 }], "the next save stores usable positions");
}

if (scenario === "player-move") {
  const render = open();
  const scene = makeScene(10, 20);
  await render(scene);
  await render(makeScene(30, 40));
  assert.deepEqual(token(), { x: 30, y: 40 });
  assert.equal(saves.length, 0, "a player's move does not make the DM's tab save the scene");
  useTokenStore.getState().updateTokenInstance("hero", { x: 50, y: 60 });
  await render({ ...makeScene(30, 40), activePlayerIds: ["player"] });
  assert.deepEqual(token(), { x: 50, y: 60 }, "an unrelated update does not take back the DM's own move");
  assert.equal(saves.length, 1);
}

if (scenario === "player") {
  const render = open(false);
  await render(makeScene(NaN, 5));
  assert.deepEqual(token(), healed);
  await render(makeScene(5, Infinity));
  assert.deepEqual(token(), healed, "player views also show the token at a visible spot");
  await render(makeScene(-60, 70));
  assert.deepEqual(token(), { x: -60, y: 70 });
}

if (scenario === "remote-move") {
  await open(false)(makeScene(10, 20));
  for (const value of unusable) useTokenStore.getState().updateTokenInstance("hero", { x: value, y: 5 });
  assert.deepEqual(token(), { x: 10, y: 20 }, "a drag cannot leave an unusable position to send");
  moveToken!("hero", 30, 40);
  await settle();
  assert.deepEqual([moves[0].x, moves[0].y, toasts.length], [30, 40, 0]);
  // Over a real connection only `data` holds the written text; `message` is transport detail.
  const serverError = (data: string) =>
    Object.assign(new ConvexError("[CONVEX M(players:moveToken)] [Request ID: test] Server Error\n  Called by client"), { data });
  for (const [error, message] of [
    [serverError("Invalid token position. Move it closer."), /^Invalid token position\. Move it closer\.$/],
    [serverError("PLAYER_AUTH_REQUIRED"), /^Sign in as this player/],
    [new Error("Server Error"), /^Couldn't move the token/],
  ] as const) {
    moveError = error;
    moveToken!("hero", 30, 40);
    await settle();
    assert.match(toasts.at(-1)!, message);
  }
  const previousCount = toasts.length;
  Object.assign(globalThis, { sessionStorage: { getItem: () => "d".repeat(64) } });
  moveError = serverError("PLAYER_AUTH_REQUIRED");
  moveToken!("hero", 30, 40);
  moveToken!("hero", 31, 41);
  await settle();
  const inactiveSeat = "Move not saved. This seat is no longer active in this tab.";
  assert.deepEqual(toasts.slice(previousCount), [inactiveSeat, inactiveSeat],
    "a move rejection alone cannot distinguish a transfer from removal by the DM");
  assert.deepEqual(toastIds.slice(previousCount), ["player-auth-required", "player-auth-required"],
    "overlapping guest move failures update the same Sonner notification");
}

console.log(`${scenario} verified`);
process.exit(0);
