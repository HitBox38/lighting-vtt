import { mock } from "bun:test";
import assert from "node:assert/strict";
import type { ReactNode } from "react";
import { createTestContainer, FakeNode } from "./reactDom";

const container = createTestContainer("/effects");
Object.defineProperty(FakeNode.prototype, "classList", {
  get(this: FakeNode & { classes?: Set<string> }) {
    this.classes ??= new Set();
    return { add: (name: string) => this.classes!.add(name), remove: (name: string) => this.classes!.delete(name), contains: (name: string) => this.classes!.has(name) };
  },
});
const observer = class { observe() {} disconnect() {} };
Object.assign(globalThis, { IntersectionObserver: observer, ResizeObserver: observer });

/** The timers of the page that are waiting to free a parked preview. */
const idle = new Map<unknown, () => void>();
const { setTimeout: realSetTimeout, clearTimeout: realClearTimeout } = globalThis;
Object.assign(globalThis, {
  setTimeout: (run: () => void, ms?: number) => {
    const id = realSetTimeout(run, ms);
    if (ms === 30_000) idle.set(id, run);
    return id;
  },
  clearTimeout: (id: ReturnType<typeof setTimeout>) => { idle.delete(id); realClearTimeout(id); },
});

const { createElement, act } = await import("react");
const pixi = await import("pixi.js");
class FakeApplication {
  static all: FakeApplication[] = [];
  static graphicsReady: Promise<unknown> = Promise.resolve();
  destroyed = false;
  stage = new pixi.Container();
  canvas = new FakeNode("CANVAS", null);
  renderer = { type: pixi.RendererType.WEBGL, screen: { width: 200, height: 100 } };
  ticks = new Set<() => void>();
  ticker = { add: (tick: () => void) => this.ticks.add(tick), remove: (tick: () => void) => this.ticks.delete(tick), start() {}, stop() {} };
  // Like Pixi's renderer, a new application adds itself to the shared ticker.
  async init() { FakeApplication.all.push(this); await FakeApplication.graphicsReady; pixi.Ticker.system.start(); }
  destroy() { this.destroyed = true; }
  frame() { for (const tick of this.ticks) tick(); }
}
class FakeMesh extends pixi.Container {}
mock.module("pixi.js", () => ({ ...pixi, Application: FakeApplication, Mesh: FakeMesh }));

type Result = { status: "ok" | "missing-program" | "error" };
const compiles = new Map<string, (result: Result) => void>();
const registry = await import("../../src/lib/effects/effectRegistry");
mock.module("../../src/lib/effects/effectRegistry", () => ({
  ...registry,
  effectRegistry: { get: (_key: string, _renderer: unknown, { glsl }: { glsl: string }) => new Promise((resolve) => compiles.set(glsl, resolve)), invalidate() {} },
  createEffectShader: () => ({ shader: null, uniforms: { uniforms: { ...registry.createEffectUniforms().uniforms }, update() {} }, destroy() {} }),
  getEffectQuadGeometry: () => null,
}));
mock.module("../../src/lib/effects/deviceLoss", () => ({ watchDeviceLoss: () => () => {} }));
// Added by #75; the fake application above has nothing for it to work on.
mock.module("../../src/lib/renderOnChange", () => ({ renderOnChange() {}, requestFrame() {}, setPaused() {} }));
mock.module("../../src/lib/effects/scriptRuntime", () => ({ getScriptSandbox: () => ({ unload() {} }) }));

const version = (name: string, glsl: string) => ({ kind: "shader", name, glsl, wgsl: "", params: [], blend: "normal", version: 1, effectId: name });
const VERSIONS: Record<string, unknown> = { a: version("a", "A"), b: version("b", "B"), twin: version("twin", "B") };
const nothing = () => null;
const children = ({ children }: { children?: ReactNode }) => children;
type Card = { hover: () => void; leave: () => void; thumb: FakeNode };
const cards: Record<string, Card> = {};
mock.module("convex/react", () => ({
  useConvexAuth: () => ({ isAuthenticated: false }),
  useQuery: (_name: unknown, args: "skip" | { effectId: string }) => (args === "skip" ? undefined : VERSIONS[args.effectId]),
  usePaginatedQuery: () => ({ status: "Exhausted", results: Object.keys(VERSIONS).map((name) => ({ _id: name, name, latestVersion: 1 })) }),
}));
mock.module("@clerk/react", () => ({ useUser: () => ({ user: null }), UserButton: nothing, Show: nothing, SignInButton: nothing }));
mock.module("../../src/lib/hooks/useAnalyticsView", () => ({ useAnalyticsView() {} }));
mock.module("../../src/lib/analytics", () => ({ ANALYTICS_EVENTS: {}, capture() {} }));
mock.module("../../src/components/ui/select", () => ({ Select: children, SelectContent: children, SelectItem: children, SelectTrigger: children, SelectValue: nothing }));
mock.module("../../src/components/organisms/AppSettingsDialog", () => ({ AppSettingsDialog: nothing }));
mock.module("../../src/components/molecules/EffectGlyph/EffectGlyph", () => ({ EffectGlyph: nothing }));
mock.module("../../src/components/molecules/PlaceEffectButton/PlaceEffectButton", () => ({ PlaceEffectButton: nothing }));
mock.module("../../src/pages/EffectLibraryPage/components/EffectDetail", () => ({ EffectDetail: nothing }));
mock.module("../../src/pages/EffectLibraryPage/components/ModerationQueue", () => ({ ModerationQueue: nothing }));
mock.module("../../src/pages/EffectLibraryPage/components/EffectCard", () => ({
  EffectCard: ({ effect, onShaderPreviewStart, onShaderPreviewEnd }: { effect: { _id: string }; onShaderPreviewStart: (effect: unknown, target: unknown) => void; onShaderPreviewEnd: (id: string) => void }) => {
    const thumb = cards[effect._id]?.thumb ?? Object.assign(new FakeNode("SPAN", null), { isConnected: true });
    cards[effect._id] = { thumb, hover: () => onShaderPreviewStart(effect, thumb), leave: () => onShaderPreviewEnd(effect._id) };
    return null;
  },
}));

const { createRoot } = await import("react-dom/client");
const { MemoryRouter } = await import("react-router-dom");
const { EffectLibraryPage } = await import("../../src/pages/EffectLibraryPage/EffectLibraryPage");
const root = createRoot(container as unknown as Element);
const step = (action: () => void) => act(async () => { action(); await new Promise((resolve) => realSetTimeout(resolve, 5)); });
await step(() => root.render(createElement(MemoryRouter, { initialEntries: ["/effects"] }, createElement(EffectLibraryPage))));

const apps = FakeApplication.all;
const app = () => apps.at(-1)!;
const compiled = (glsl: string, status: Result["status"] = "ok") => step(() => compiles.get(glsl)!({ status }));
/** What the user sees on each card: nothing, or the live preview. */
const shown = () => Object.entries(cards).filter(([, { thumb }]) => thumb.childNodes.some((host) => !(host as unknown as HTMLElement).classList.contains("invisible"))).map(([name]) => name);
const attached = () => Object.entries(cards).filter(([, { thumb }]) => thumb.childNodes.length > 0).map(([name]) => name);

await step(cards.a.hover);
await compiled("A");
app().frame();
assert.deepEqual(shown(), ["a"]);

await step(() => { cards.a.leave(); cards.b.hover(); });
app().frame();
assert.deepEqual([attached(), shown()], [["b"], []], "the previous effect is not shown on the new card while the new one compiles");
await compiled("B");
app().frame();
assert.deepEqual(shown(), ["b"]);
await step(() => { cards.b.leave(); cards.twin.hover(); });
assert.deepEqual([attached(), shown()], [["twin"], []], "nor when both effects share a shader, until a frame is drawn");
app().frame();
assert.deepEqual(shown(), ["twin"]);
await step(() => { cards.twin.leave(); cards.a.hover(); cards.a.leave(); cards.b.hover(); });
app().frame();
assert.deepEqual([attached(), shown()], [["b"], ["b"]], "the last card hovered gets the preview");
assert.equal(apps.length, 1, "every card used the same renderer");

await step(cards.b.leave);
assert.deepEqual(attached(), []);
assert.equal(pixi.Ticker.system.started, false, "a parked preview asks for no animation frames");
await step(cards.a.hover);
assert.equal(pixi.Ticker.system.started, true);
await compiled("A", "error");
app().frame();
assert.deepEqual(shown(), ["a"], "a broken shader shows its stand-in");
await step(cards.a.leave);
assert.equal(app().destroyed, true, "a renderer that failed is not kept");

await step(() => { cards.b.hover(); });
assert.equal(apps.length, 2);
await step(cards.b.leave);
assert.equal(app().destroyed, false);
assert.equal(idle.size, 1);
await step(() => [...idle.values()][0]());
assert.equal(app().destroyed, true, "a preview parked for long is freed");
let ready: (value: null) => void = () => {};
FakeApplication.graphicsReady = new Promise((resolve) => { ready = resolve; });
await step(cards.b.hover);
await step(cards.b.leave);
await step(() => ready(null));
assert.equal(pixi.Ticker.system.started, false, "also when the pointer left before the renderer was ready");
await step(() => root.unmount());
assert.ok(apps.length === 3 && apps.every(({ destroyed }) => destroyed), "leaving the page frees the parked preview");

console.log("hover preview verified");
process.exit(0);
