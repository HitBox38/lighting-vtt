import assert from "node:assert/strict";
import { mock } from "bun:test";
import { getFunctionName } from "convex/server";
import type { EffectInstance } from "@shared/effects";
import { createTestContainer } from "./reactDom";

const container = createTestContainer("/scene");
const stored = new Map<string, string>();
Object.assign(globalThis, { sessionStorage: {
  getItem: (key: string) => stored.get(key) ?? null, setItem: (key: string, value: string) => { stored.set(key, value); },
} });

let isLoading = true;
let answers: Record<string, unknown> = {};
let asked: Record<string, unknown> = {};
type Query = Parameters<typeof getFunctionName>[0];
const ask = (query: Query, args: unknown) => {
  if (args === "skip") return undefined;
  const name = getFunctionName(query);
  asked[name] = args;
  return answers[name];
};
mock.module("convex/react", () => ({
  useConvexAuth: () => ({ isLoading, isAuthenticated: false }),
  useQuery: ask,
  useQueries: (queries: Record<string, { query: Query; args: unknown }>) =>
    Object.fromEntries(Object.entries(queries).map(([key, { query, args }]) => [key, ask(query, args)])),
}));

const { act, createElement } = await import("react");
const { createRoot } = await import("react-dom/client");
const { saveGuestPlayerToken } = await import("../../src/lib/playerSession");
const { useSceneQuery } = await import("../../src/lib/hooks/useSceneQuery");
const { useDmOnline } = await import("../../src/pages/ScenePage/hooks/useDmOnline");
const { useEffectDefinitions } = await import("../../src/lib/effects/hooks/useEffectDefinitions");

const instances = [{ effectId: "effect", version: 1 }] as EffectInstance[];
let scene: unknown;
const report = (value: unknown) => { scene = value; };
function Probe({ playerId }: { playerId: string | null }) {
  report(useSceneQuery("scene", playerId));
  useDmOnline("scene", playerId);
  useEffectDefinitions(instances, "scene", playerId);
  return null;
}
const show = async (playerId: string | null, signInLoading: boolean) => {
  asked = {};
  isLoading = signInLoading;
  const root = createRoot(container as unknown as Element);
  await act(async () => { root.render(createElement(Probe, { playerId })); });
  await act(async () => { root.unmount(); });
};

const guestToken = "a".repeat(64);
saveGuestPlayerToken("scene", "guest", guestToken);
const found = { name: "Cave" };
answers = { "scenes:getById": found, "players:getTokenMoves": null };

await show("guest", true);
assert.deepEqual(asked, {
  "scenes:getById": { id: "scene", playerId: "guest", guestToken, positions: false },
  "players:getTokenMoves": { sceneId: "scene", playerId: "guest", guestToken },
  "players:getDmLastSeen": { sceneId: "scene", playerId: "guest", guestToken },
  "effects:getVersions": { refs: [{ effectId: "effect", version: 1 }], sceneId: "scene", playerId: "guest", guestToken },
}, "a guest does not wait for sign-in");
assert.equal(scene, found);

for (const playerId of [null, "member"]) {
  await show(playerId, true);
  assert.deepEqual(asked, {}, "anyone without a guest proof waits for sign-in");
  assert.equal(scene, undefined);
}

answers = { "scenes:getById": null };
await show("guest", true);
assert.equal(scene, undefined, "an old proof is no refusal while the account may still have access");
await show("guest", false);
assert.equal(scene, null);
console.log("guest first verified");
process.exit(0);
