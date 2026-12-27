import { mock } from "bun:test";
import assert from "node:assert/strict";
import type { Container } from "pixi.js";
import type { GameCanvasProps } from "../../src/components/templates/GameCanvas/types";
import { createTestContainer, type FakeNode } from "./reactDom";

// Separate process: the real page, camera hook and preview sprite run in React with a fake image loader.
const nothing = () => {};
let address = "";
let scene: Record<string, unknown> = {};
let canvas: GameCanvasProps | undefined;
mock.module("react-router-dom", () => ({ useSearchParams: () => [new URLSearchParams(address)] }));
mock.module("@posthog/react", () => ({ usePostHog: () => ({ capture: nothing }) }));
mock.module("sonner", () => ({ toast: nothing }));
mock.module("../../src/lib/convex", () => ({ convexClient: {} }));
mock.module("../../src/lib/hooks/useSceneQuery", () => ({ useSceneQuery: () => scene }));
mock.module("../../src/pages/ScenePage/hooks/useMapTiles", () => ({ useMapTiles: () => null }));
mock.module("../../src/components/templates/GameCanvas", () => ({ GameCanvas: (props: GameCanvasProps) => { canvas = props; return null; } }));
mock.module("../../src/components/organisms/RemotePlayerHud", () => ({ RemotePlayerHud: () => null }));
mock.module("../../src/pages/ScenePage/hooks/useLoadScene", () => ({ useLoadScene: () => ({ sceneLoaded: true, lastAppliedUpdatedAtRef: { current: null } }) }));
for (const hook of ["useAutosavePage", "useDmOnline", "usePlayerTokenPositions", "useSceneAnalytics", "useSyncedSceneState"]) {
  mock.module(`../../src/pages/ScenePage/hooks/${hook}`, () => ({ [hook]: nothing }));
}

const container = createTestContainer("/scene");
const images: Array<{ src: string; onload: (() => void) | null }> = [];
Object.assign(globalThis, { Image: class { src = ""; onload = null; width = 640; height = 320; constructor() { images.push(this); } } });
const { act, createElement } = await import("react");
const { createRoot } = await import("react-dom/client");
const { ScenePage } = await import("../../src/pages/ScenePage");
const { useCanvasInteraction } = await import("../../src/components/templates/GameCanvas/hooks/useCanvasInteraction");
const { MapPreviewSprite } = await import("../../src/components/templates/GameCanvas/components/GameCanvasStage/MapPreviewSprite");
const root = createRoot(container as unknown as Element);

// Only the creator's own editing view gets a preview, also when a player view receives the full scene.
const openPage = async (query: string, isCreator: boolean) => {
  address = `id=s&${query}`;
  scene = { mapUrl: "map", thumbnailUrl: "small#4096x2048", isCreator, players: [] };
  await act(async () => { root.render(createElement(ScenePage)); });
  return canvas?.thumbnailUrl;
};
assert.equal(await openPage("", true), "small#4096x2048");
assert.equal(await openPage("isGM=false", true), undefined);
assert.equal(await openPage("playerId=p", true), undefined);
assert.equal(await openPage("", false), undefined);

// The camera is centred once Pixi has mounted, and stays where the user moved it when the map replaces the preview.
let interaction!: ReturnType<typeof useCanvasInteraction>;
function Canvas({ size }: { size: { width: number; height: number } | null }) {
  const current = useCanvasInteraction({ isGM: true, mapTexture: size, viewportSize });
  // eslint-disable-next-line react-hooks/globals -- The test drives the hook from outside.
  interaction = current;
  return null;
}
const viewportSize = { width: 1000, height: 1000 };
const position = { x: 0, y: 0, set(x: number, y: number) { position.x = x; position.y = y; } };
const camera = { position, scale: { x: 1, y: 1, set: nothing } } as unknown as Container;
const show = (size: { width: number; height: number } | null) => act(async () => { root.render(createElement(Canvas, { size })); });
await show({ width: 4096, height: 2048 });
await act(async () => { interaction.attachContainer(camera); });
assert.deepEqual([position.x, position.y], [-1548, -524]);
position.set(5, 6);
await show({ width: 4096, height: 2048 });
assert.deepEqual([position.x, position.y], [5, 6], "the same size again must not move the camera");
await show(null);
await show({ width: 2000, height: 1000 });
assert.deepEqual([position.x, position.y], [-500, 0], "another map is centred again");

// The preview fills the map's place, and its texture is freed only after the sprite is gone.
let freed = 0;
const { Texture: PixiTexture } = await import("pixi.js");
const destroy = PixiTexture.prototype.destroy;
PixiTexture.prototype.destroy = function (destroySource) {
  assert.equal(sprite(), undefined, "Pixi must not draw a destroyed texture");
  assert.equal(destroySource, true);
  freed++;
  destroy.call(this, destroySource);
};
const sprite = () => [...(container as FakeNode).all()].find((node) => node.nodeName.toLowerCase() === "pixisprite");
await act(async () => { root.render(createElement(MapPreviewSprite, { url: "small", width: 4096, height: 2048 })); });
assert.equal(sprite(), undefined);
await act(async () => { images.at(-1)!.onload!(); });
assert.deepEqual([sprite()?.attributes.width, sprite()?.attributes.height], ["4096", "2048"]);
await act(async () => { root.render(null); });
assert.equal(freed, 1);
// The map was faster: the download stops and nothing appears later.
await act(async () => { root.render(createElement(MapPreviewSprite, { url: "slow", width: 1, height: 1 })); });
await act(async () => { root.render(null); });
assert.deepEqual([images.at(-1)!.src, images.at(-1)!.onload], ["", null]);

console.log("map preview verified");
process.exit(0);
