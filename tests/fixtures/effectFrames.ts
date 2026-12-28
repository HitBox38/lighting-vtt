import assert from "node:assert/strict";
import { mock } from "bun:test";
import { Container, GpuProgram, Rectangle, RendererType, SystemRunner, updateRenderGroupTransforms } from "pixi.js";
import type { EffectInstance } from "../../shared/effects";
import { FakeNode, createTestContainer } from "./reactDom";

const page = createTestContainer("/scene");
const stage = new Container();
const camera = stage.addChild(new Container());
stage.enableRenderGroup();
const destroy = new SystemRunner("destroy");
let loseDevice!: (info: { reason: string }) => void;
const lost = new Promise<{ reason: string }>((resolve) => { loseDevice = resolve; });
const warnings: string[] = [];
const app = {
  stage,
  screen: new Rectangle(0, 0, 800, 600),
  renderer: { type: RendererType.WEBGPU, width: 800, height: 600, gpu: { device: { lost } }, runners: { destroy } },
};
let requests = 0;
let animatedRequests = 0;
let tick = () => {};
const shader = (effectId: string, color: string) => ({
  effectId, version: 1, kind: "shader", name: effectId, blend: "normal", params: [],
  wgsl: `fn effectMain(fx: EffectInput) -> vec4<f32> { return vec4<f32>(${color}); }`,
});
const versions = [shader("moving", "sin(fx.time)"), shader("still", "fx.dist")];
mock.module("@pixi/react", () => ({
  useApplication: () => ({ app, isInitialised: true }),
  useTick: (callback: () => void) => { tick = callback; },
}));
mock.module("convex/react", () => ({ useConvexAuth: () => ({ isLoading: false }), useQuery: () => versions }));
mock.module("sonner", () => ({ toast: { error() {}, warning(message: string) { warnings.push(message); } } }));
mock.module("../../src/lib/convex", () => ({ convexClient: {} }));
mock.module("../../src/lib/renderOnChange", () => ({ requestFrame: () => { requests++; }, requestAnimatedFrame: () => { animatedRequests++; } }));

const { act, createElement } = await import("react");
const { createRoot } = await import("react-dom/client");
const { effectRegistry } = await import("../../src/lib/effects/effectRegistry");
const { assembleWgsl } = await import("../../shared/effectShaderContract");
const { useLightStore } = await import("../../src/stores/lightStore/lightStore");
const { EffectLayer } = await import("../../src/components/organisms/EffectLayer");

// Everything but the GPU compile is real.
effectRegistry.get = async (_key, _renderer, definition) => {
  const { source } = assembleWgsl(definition.wgsl!);
  return {
    status: "ok", backend: "webgpu", glProgram: null, warnings: [],
    gpuProgram: new GpuProgram({ vertex: { source, entryPoint: "mainVertex" }, fragment: { source, entryPoint: "mainFragment" } }),
  };
};
// React hands the layer a page element where Pixi's reconciler would hand it a container.
const createPageElement = document.createElement.bind(document);
document.createElement = ((name: string) => {
  const node = createPageElement(name) as unknown as FakeNode;
  if (name !== "pixiContainer") return node;
  return Object.assign(node, { addChild: (child: Container) => camera.addChild(child), sortChildren() {} });
}) as typeof document.createElement;

const effect = (id: string, effectId: string, x: number, extra: Partial<EffectInstance> = {}): EffectInstance =>
  ({ id, effectId, version: 1, x, y: 300, radius: 100, rotation: 0, params: {}, ...extra });
const show = async (...effects: EffectInstance[]) => {
  requests = 0;
  await act(async () => useLightStore.setState({ effects }));
  return requests;
};
/** Draws the change like Pixi would, then counts the ticks that asked for an animation frame in the next five. */
const frames = () => {
  updateRenderGroupTransforms(stage.renderGroup, true);
  requests = animatedRequests = 0;
  for (let i = 0; i < 5; i++) tick();
  assert.equal(requests, 0, "a moving effect only asks for frames at the limited rate");
  return animatedRequests;
};

const root = createRoot(page as unknown as Element);
await act(async () => root.render(createElement(EffectLayer, { mapTexture: null })));

await show(effect("a", "moving", 400));
assert.equal(frames(), 5, "a moving effect in view is drawn every frame");

camera.x = 600;
assert.equal(frames(), 0, "panned out of view");
camera.x = 0;
assert.equal(frames(), 5, "moving again right after the draw that brought it back");
app.screen.width = 200;
assert.equal(frames(), 0, "outside a smaller canvas");
app.screen.width = 800;
assert.equal(frames(), 5, "inside a bigger canvas");

camera.scale.set(0.5);
await show(effect("a", "moving", 1660));
assert.equal(frames(), 5, "zoomed out: centre 30 px outside, 50 px radius");
await show(effect("a", "moving", 1735));
assert.equal(frames(), 5, "a turned corner reaches further than the radius");
await show(effect("a", "moving", 1800));
assert.equal(frames(), 0, "zoomed out: out of reach");
camera.scale.set(1);

await show(effect("a", "moving", 5000), effect("b", "moving", 400));
assert.equal(frames(), 5, "one of two in view is enough");

const still = effect("s", "still", 400);
await show(still);
assert.equal(frames(), 0, "a timeless effect in view stays asleep");
for (const change of [{ params: { size: 2 } }, { x: 420 }, { radius: 90 }, { rotation: 1 }, { hidden: true }]) {
  assert.ok(await show({ ...still, ...change }) > 0, `a timeless effect is drawn after ${JSON.stringify(change)}`);
  assert.equal(frames(), 0);
}
assert.ok(await show() > 0, "removing it is drawn");
assert.equal(frames(), 0);
// Removing a player can destroy the renderer before React unmounts its effect layer.
assert.equal(destroy.empty, false);
destroy.emit();
destroy.destroy();
loseDevice({ reason: "unknown" });
await Promise.resolve();
assert.deepEqual(warnings, []);
await act(async () => root.unmount());
console.log("effect frames verified");
process.exit(0);
