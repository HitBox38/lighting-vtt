import { mock } from "bun:test";
import assert from "node:assert/strict";
import { Assets, Texture } from "pixi.js";
import type { GameCanvasProps, MapTileSet } from "../../src/components/templates/GameCanvas/types";
import { createTestContainer } from "./reactDom";

// Separate process: the real page and map hook run in React with a fake backend and image loader.
const nothing = () => {};
let auth = { isLoading: false };
let answer: unknown;
const asked: unknown[] = [];
let canvas: GameCanvasProps | undefined;
mock.module("convex/react", () => ({
  useConvexAuth: () => auth,
  useQueries: (queries: Record<string, { args: unknown }>) => {
    if (queries.tiles) asked.push(queries.tiles.args);
    return queries.tiles ? { tiles: answer } : {};
  },
}));
mock.module("../../src/lib/convex", () => ({ convexClient: {} }));
mock.module("sonner", () => ({ toast: nothing }));
mock.module("@posthog/react", () => ({ usePostHog: () => ({ capture: nothing }) }));
mock.module("react-router-dom", () => ({ useSearchParams: () => [new URLSearchParams("id=s&playerId=p")] }));
mock.module("../../src/lib/playerSession", () => ({ readGuestPlayerToken: () => "proof" }));
let disconnected = false;
mock.module("../../src/lib/hooks/useSceneQuery", () => ({ useSceneQuery: () =>
  disconnected ? null : { mapUrl: "map", isCreator: false, players: [] } }));
mock.module("../../src/components/templates/GameCanvas", () => ({ GameCanvas: (props: GameCanvasProps) => { canvas = props; return null; } }));
mock.module("../../src/components/organisms/RemotePlayerHud", () => ({ RemotePlayerHud: () => null }));
mock.module("../../src/pages/ScenePage/hooks/useLoadScene", () => ({ useLoadScene: () => ({ sceneLoaded: true, lastAppliedUpdatedAtRef: { current: null } }) }));
for (const hook of ["useAutosavePage", "useDmOnline", "usePlayerTokenPositions", "useSceneAnalytics", "useSyncedSceneState"]) {
  mock.module(`../../src/pages/ScenePage/hooks/${hook}`, () => ({ [hook]: nothing }));
}
mock.module("../../src/components/templates/GameCanvas/mapLoader", () => ({ mapLoader: { id: "uploaded-map" } }));
mock.module("../../src/lib/imageLoader", () => ({}));

const container = createTestContainer("/scene");
const { act, createElement } = await import("react");
const { createRoot } = await import("react-dom/client");
const { ScenePage } = await import("../../src/pages/ScenePage");
const { useMapTexture } = await import("../../src/components/templates/GameCanvas/hooks/useMapTexture");
const root = createRoot(container as unknown as Element);
const page = () => act(async () => { root.render(createElement(ScenePage)); });

// The map must not start to download before it is known whether there are tiles. Guests prove who they are.
await page();
assert.equal(canvas, undefined);
assert.deepEqual(asked[0], { sceneId: "s", playerId: "p", guestToken: "proof" });
const tiles: MapTileSet = { width: 8192, height: 5461, baseUrl: "https://files.invalid/", keys: ["overview", "tile"] };
for (const [value, expected] of [[tiles, tiles], [null, null], ["missing", "missing"], [new Error("Could not find public function"), null]]) {
  answer = value;
  auth = { ...auth };
  await page();
  assert.deepEqual(canvas?.mapTiles, expected);
}

// A transfer revokes the old tab even while its other subscriptions are settling.
disconnected = true;
canvas = undefined;
answer = undefined;
await page();
assert.equal(canvas, undefined);
assert.match(container.textContent, /Guest session disconnected/);
assert.match(container.textContent, /other tab/);

// With tiles only the overview loads, at the exact size of the map. When it cannot load, the map itself does.
const loads: string[] = [];
let overviewFails = false;
Assets.load = (async ({ src, data }: { src: string; data?: { resolution: number } }) => {
  loads.push(src);
  if (overviewFails && src.endsWith("overview")) throw new Error("gone");
  assert.equal(data?.resolution, src === "map" ? undefined : 0.25);
  return new Texture();
}) as never;
console.error = nothing;
let result!: ReturnType<typeof useMapTexture>;
function Map({ set }: { set: MapTileSet | null }) {
  const current = useMapTexture("map", set);
  // eslint-disable-next-line react-hooks/globals -- The test reads the hook from outside.
  result = current;
  return null;
}
const showMap = async (set: MapTileSet | null) => {
  loads.length = 0;
  await act(async () => { root.render(null); });
  await act(async () => { root.render(createElement(Map, { set })); });
};
await showMap(tiles);
assert.deepEqual([loads, result.tiled, result.mapTexture?.width, result.mapTexture?.height], [["https://files.invalid/overview"], true, 8192, 5461]);
await showMap(null);
assert.deepEqual([loads, result.tiled, result.mapFailed], [["map"], false, false]);
overviewFails = true;
await showMap(tiles);
assert.deepEqual([loads, result.tiled, result.mapFailed], [["https://files.invalid/overview", "map"], false, false]);
assert.ok(result.mapTexture);

console.log("map tile page verified");
process.exit(0);
