import assert from "node:assert/strict";
import { mock } from "bun:test";
import { createTestContainer } from "./reactDom";

const container = createTestContainer("/scene");
mock.module("../../src/lib/convex", () => ({ convexClient: {} }));
mock.module("@posthog/react", () => ({ usePostHog: () => ({ capture() {} }) }));
mock.module("sonner", () => ({ toast: { error() {} } }));

const { act, createElement, Profiler } = await import("react");
const { createRoot } = await import("react-dom/client");
const { useCanvasInteraction } = await import("../../src/components/templates/GameCanvas/hooks/useCanvasInteraction");
const { useEffectManager } = await import("../../src/stores/lightStore/hooks/useEffectManager");
const { useLightStore } = await import("../../src/stores/lightStore/lightStore");
const { useTokenStore } = await import("../../src/stores/tokenStore/tokenStore");

const renders = { canvas: 0, effects: 0 };
const viewportSize = { width: 800, height: 600 };
function Canvas() {
  useCanvasInteraction({ isGM: true, mapTexture: null, viewportSize });
  return null;
}
function EffectActions() {
  useEffectManager();
  return null;
}
const root = createRoot(container as unknown as Element);
const onRender = (id: string) => { renders[id as keyof typeof renders]++; };
await act(async () => root.render([
  createElement(Profiler, { key: "canvas", id: "canvas", onRender }, createElement(Canvas)),
  createElement(Profiler, { key: "effects", id: "effects", onRender }, createElement(EffectActions)),
]));

const tokens = useTokenStore.getState();
const template = tokens.addTokenTemplate({ name: "Hero", imageUrl: "https://test.invalid/hero.png", imageKey: "hero", borderColor: "#ffffff" });
const token = tokens.addTokenInstance(template, 0, 0);
const effect = useLightStore.getState().addEffect({ effectId: "effect", version: 1, x: 0, y: 0, params: {} });
assert.ok(token && effect);

const before = { ...renders };
assert.ok(before.canvas > 0 && before.effects > 0);
for (let x = 1; x <= 60; x++) {
  await act(async () => {
    tokens.updateTokenInstance(token, { x, y: x });
    useLightStore.getState().updateEffect(effect, { x, y: x });
  });
}
assert.equal(useTokenStore.getState().tokens[0].x, 60);
assert.equal(useLightStore.getState().effects[0].x, 60);
assert.deepEqual(renders, before, "60 drag moves render neither component");

await act(async () => tokens.setPlacementTemplateId(template));
assert.equal(renders.canvas, before.canvas + 1, "choosing a token to place still reaches the canvas");
console.log("canvas renders verified");
process.exit(0);
