import { EventEmitter } from "node:events";
import { afterEach, beforeEach, expect, jest, spyOn, test } from "bun:test";
import { Container, Graphics, Ticker, UPDATE_PRIORITY, updateRenderGroupTransforms, type Application, type RenderGroup } from "pixi.js";
import { AWAKE_MS, renderOnChange, requestAnimatedFrame, requestFrame, SAFETY_DRAW_MS, setPaused, SOFTWARE_SAFETY_CHECKS } from "../src/lib/renderOnChange";

let now = 0;
let clock: ReturnType<typeof spyOn<typeof performance, "now">>;
/** Animation frames the page has asked for, as the browser would hold them. */
let queued = new Map<number, FrameRequestCallback>();
let frameId = 0;
const stages: Container[] = [];
const newPage = () => Object.assign(new EventTarget(), { hidden: false });
let page = newPage();
const real = { document: globalThis.document, raf: globalThis.requestAnimationFrame, caf: globalThis.cancelAnimationFrame, autoStart: Ticker.system.autoStart };
beforeEach(() => {
  // First, because it also replaces the clock and requestAnimationFrame.
  jest.useFakeTimers();
  now = 1000;
  Ticker.system.lastTime = now;
  queued = new Map();
  page = newPage();
  clock = spyOn(performance, "now").mockImplementation(() => now);
  Object.assign(globalThis, {
    document: page,
    requestAnimationFrame: (callback: FrameRequestCallback) => { queued.set(++frameId, callback); return frameId; },
    cancelAnimationFrame: (id: number) => { queued.delete(id); },
  });
});
afterEach(() => {
  for (const stage of stages.splice(0)) if (!stage.destroyed) stage.destroy();
  Ticker.system.stop();
  Ticker.system.autoStart = real.autoStart;
  jest.useRealTimers();
  clock.mockRestore();
  Object.assign(globalThis, { document: real.document, requestAnimationFrame: real.raf, cancelAnimationFrame: real.caf });
});

function wait(ms: number) {
  now += ms;
  jest.advanceTimersByTime(ms);
}

/** Runs `count` display refreshes, `ms` apart, and returns how many of them the page asked for. */
function refresh(count: number, ms = 1000 / 60) {
  let asked = 0;
  for (let i = 0; i < count; i++) {
    now += ms;
    // Every callback in a frame gets the same time, however long the earlier ones took.
    const frame = now;
    const callbacks = [...queued.values()];
    queued.clear();
    if (callbacks.length) asked++;
    for (const callback of callbacks) callback(frame);
  }
  return asked;
}

/** Clears the same change records that Pixi's RenderGroupSystem clears when it draws. */
function drawn(group: RenderGroup) {
  group.instructionSet.renderPipes = { graphics: { updateRenderable() {} } };
  updateRenderGroupTransforms(group, true);
  group.structureDidChange = false;
  group.childrenRenderablesToUpdate.index = 0;
  group.renderGroupChildren.forEach(drawn);
}

/** Real Pixi stage and ticker; only the GPU draw is replaced with a counter. */
function setup(graphicsCard = "ANGLE (NVIDIA GeForce RTX 2080 Ti)") {
  const stage = new Container();
  stages.push(stage);
  const map = new Container();
  const token = new Graphics().rect(0, 0, 10, 10).fill(0xffffff);
  stage.addChild(map);
  map.addChild(token);
  const ticker = new Ticker();
  const gl = { getExtension: () => ({ UNMASKED_RENDERER_WEBGL: 1 }), getParameter: () => graphicsCard };
  const app = {
    stage, ticker, renderer: Object.assign(new EventEmitter(), { gl }), canvas: new EventTarget(), draws: 0,
    render() {
      this.draws++;
      stage.enableRenderGroup();
      drawn(stage.renderGroup);
    },
  };
  ticker.add(app.render, app, UPDATE_PRIORITY.LOW);
  ticker.start();
  const pixi = app as unknown as Application;
  renderOnChange(pixi);
  /** Draws made over `count` display refreshes, `ms` apart. */
  const frames = (count: number, ms?: number) => {
    const before = app.draws;
    refresh(count, ms);
    return app.draws - before;
  };
  frames(1);
  return { app, pixi, stage, map, token, ticker, frames };
}
/** Enough refreshes for an unchanged canvas to stop asking for frames. */
const SETTLE = Math.ceil((AWAKE_MS / 1000) * 60) + 2;

test("an unchanged canvas stops asking for frames, and so does Pixi's shared ticker", () => {
  const system = () => {};
  // As in a real page: Pixi's own renderer starts the shared ticker before the app exists.
  Ticker.system.autoStart = true;
  Ticker.system.add(system);
  const { frames } = setup();
  frames(SETTLE);
  expect(refresh(600)).toBe(0);
  Ticker.system.remove(system);
});

test("every kind of change is drawn on the next frame, once, awake or asleep", () => {
  const { app, pixi, map, token, frames } = setup();
  const nested = new Container();
  const changes: Record<string, () => void> = {
    pan: () => map.position.set(5, 5),
    zoom: () => map.scale.set(2),
    redraw: () => { token.clear().circle(0, 0, 5).fill(0xff0000); },
    fade: () => { token.alpha = 0.5; },
    hide: () => { token.visible = false; },
    show: () => { token.visible = true; },
    tint: () => { token.tint = 0x00ff00; },
    add: () => { map.addChild(nested); },
    "nested render group": () => { nested.enableRenderGroup(); nested.addChild(new Graphics().rect(0, 0, 1, 1).fill(0)); },
    "move inside a nested render group": () => { nested.children[0].x += 1; },
    remove: () => { map.removeChild(nested); },
    resize: () => { app.renderer.emit("resize"); },
    "restored graphics context": () => { app.canvas.dispatchEvent(new Event("webglcontextrestored")); },
    "tab shown again": () => { page.dispatchEvent(new Event("visibilitychange")); },
    "requested frame": () => requestFrame(pixi),
  };
  for (const settle of [1, SETTLE]) {
    for (const [name, change] of Object.entries(changes)) {
      frames(settle);
      const asleep = settle === SETTLE;
      expect([name, queued.size]).toEqual([name, asleep ? 0 : 1]);
      change();
      expect([name, frames(1)]).toEqual([name, 1]);
      expect([name, frames(5)]).toEqual([name, 0]);
    }
    map.scale.set(1);
    map.position.set(0, 0);
    token.alpha = 1;
    token.tint = 0xffffff;
  }
});

test("a sleeping canvas is drawn now and then as a safety net, but not in a hidden tab", () => {
  const { app, frames } = setup();
  frames(SETTLE);
  const before = app.draws;
  for (let i = 0; i < 3; i++) wait(SAFETY_DRAW_MS);
  expect(app.draws - before).toBe(3);
  expect(queued.size).toBe(0);
  page.hidden = true;
  for (let i = 0; i < 3; i++) wait(SAFETY_DRAW_MS);
  expect(app.draws - before).toBe(3);
});

/** Undoes the interception of Pixi's change reports, as a Pixi upgrade might. */
function breakWaking(stage: Container) {
  expect(Reflect.deleteProperty(stage.renderGroup, "onChildUpdate")).toBe(true);
}

test("a change that fails to wake a sleeping canvas is drawn by the next safety check, which wakes it", () => {
  const { app, stage, map, frames } = setup();
  frames(SETTLE);
  breakWaking(stage);
  map.x += 1;
  expect(queued.size).toBe(0);
  const before = app.draws;
  wait(SAFETY_DRAW_MS);
  expect([app.draws - before, queued.size]).toEqual([1, 1]);
  map.x += 1;
  expect(frames(1)).toBe(1);
});

test.each([
  "ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero)), SwiftShader driver)",
  "ANGLE (Microsoft, Microsoft Basic Render Driver Direct3D11)",
  "llvmpipe (LLVM 15.0.7, 256 bits)",
])("without a GPU only some safety checks draw, but each one still finds a missed change: %s", (graphicsCard) => {
  const { app, stage, map, frames } = setup(graphicsCard);
  frames(SETTLE);
  const before = app.draws;
  for (let i = 0; i < SOFTWARE_SAFETY_CHECKS - 1; i++) wait(SAFETY_DRAW_MS);
  expect([app.draws - before, jest.getTimerCount()]).toEqual([0, 1]);
  wait(SAFETY_DRAW_MS);
  expect([app.draws - before, jest.getTimerCount()]).toEqual([1, 1]);
  breakWaking(stage);
  map.x += 1;
  wait(SAFETY_DRAW_MS);
  expect([app.draws - before, queued.size]).toEqual([2, 1]);
});

test("Pixi's shared ticker runs by itself again once the last canvas is gone", () => {
  const first = setup();
  const second = setup();
  let ticks = 0;
  const system = () => { ticks++; };
  Ticker.system.add(system);
  for (const { frames } of [first, second]) frames(SETTLE);
  for (const [{ app, stage }, expected] of [[first, 0], [second, 5]] as const) {
    Object.assign(app, { ticker: null });
    stage.destroy();
    ticks = 0;
    refresh(5);
    expect(ticks).toBe(expected);
  }
  Ticker.system.remove(system);
});

test("hiding the tab does not wake a sleeping canvas", () => {
  const { app, frames } = setup();
  frames(SETTLE);
  const before = app.draws;
  page.hidden = true;
  page.dispatchEvent(new Event("visibilitychange"));
  expect(queued.size).toBe(0);
  page.hidden = false;
  page.dispatchEvent(new Event("visibilitychange"));
  refresh(1);
  expect(app.draws - before).toBe(1);
});

test("Pixi's shared ticker runs once per frame while any canvas is awake", () => {
  const still = setup();
  const playing = setup();
  let ticks = 0;
  const system = () => { ticks++; };
  Ticker.system.add(system);
  const shader = () => requestFrame(playing.pixi);
  playing.ticker.add(shader);
  // Real time passes between two canvases in one frame.
  for (const { ticker } of [still, playing]) ticker.add(() => { now += 2; }, undefined, UPDATE_PRIORITY.UTILITY);
  still.map.x += 1;
  refresh(10);
  expect([still.ticker.started, playing.ticker.started, ticks]).toEqual([true, true, 10]);
  still.frames(SETTLE);
  ticks = 0;
  expect(still.frames(30)).toBe(0);
  expect(ticks).toBe(30);
  playing.ticker.remove(shader);
  playing.frames(SETTLE);
  expect(refresh(60)).toBe(0);
  Ticker.system.remove(system);
});

test("a paused canvas stays stopped through changes and draws them when resumed", () => {
  const { pixi, map, frames } = setup();
  for (const settle of [1, SETTLE]) {
    frames(settle);
    setPaused(pixi, true);
    map.x += 1;
    requestFrame(pixi);
    expect(refresh(10)).toBe(0);
    expect(jest.getTimerCount()).toBe(0);
    setPaused(pixi, false);
    expect(frames(1)).toBe(1);
  }
  frames(SETTLE);
  setPaused(pixi, false);
  expect(queued.size).toBe(0);
});

test("a destroyed canvas is left alone", () => {
  const { app, stage, map, pixi, frames } = setup();
  frames(SETTLE);
  // The order in which Pixi destroys an application.
  Object.assign(app, { ticker: null });
  stage.destroy();
  expect(jest.getTimerCount()).toBe(0);
  map.x = 4;
  requestFrame(pixi);
  setPaused(pixi, true);
  setPaused(pixi, false);
  let heard = 0;
  Object.defineProperty(page, "hidden", { get: () => { heard++; return false; } });
  page.dispatchEvent(new Event("visibilitychange"));
  expect([queued.size, heard]).toEqual([0, 0]);
});

test("a listener that animates the stage or a shader draws every frame", () => {
  const { pixi, map, ticker, frames } = setup();
  const pan = () => { map.x += 1; };
  ticker.add(pan);
  expect(frames(30)).toBe(30);
  ticker.remove(pan);
  expect(frames(10)).toBe(0);
  const shader = () => requestFrame(pixi);
  ticker.add(shader);
  expect(frames(30)).toBe(30);
  ticker.remove(shader);
  expect(frames(10)).toBe(0);
});

/** A canvas with an effect that moves by itself, on a screen with this refresh rate that has been running for a while. */
function setupEffect(hz: number) {
  const canvas = setup();
  canvas.ticker.add(() => requestAnimatedFrame(canvas.pixi));
  canvas.frames(40, 1000 / hz);
  /** Which of the next `count` refreshes were drawn, such as "x..x..". */
  const pattern = (count: number, ms = 1000 / hz) => Array.from({ length: count }, () => (canvas.frames(1, ms) ? "x" : ".")).join("");
  return { ...canvas, pattern };
}

test.each([
  [50, 1], [59.94, 1], [60, 1], [75, 1], [100, 1], [119.88, 2], [120, 2], [144, 2], [165, 2], [175, 2], [239.76, 4], [240, 4], [360, 6],
])("on a %p Hz screen an effect alone is drawn on every refresh number %p", (hz, every) => {
  const { pattern } = setupEffect(hz);
  expect(pattern(60)).toContain(("x" + ".".repeat(every - 1)).repeat(60 / every - 1));
});

test("anything else that changes is drawn on every refresh, also next to an effect", () => {
  const { pixi, map, ticker, pattern } = setupEffect(240);
  const pan = () => { map.x += 1; };
  ticker.add(pan);
  expect(pattern(40)).toBe("x".repeat(40));
  ticker.remove(pan);
  // The effect goes on in its own rhythm, counted from the last drawn frame.
  expect(pattern(8)).toBe("...x...x");
  requestFrame(pixi);
  expect(pattern(8)).toBe("x...x...");
});

test("an effect never waits longer after the refresh rate changes, and soon follows the new one", () => {
  const { pattern } = setupEffect(240);
  expect(pattern(60, 1000 / 60)).toBe("x".repeat(60));
  pattern(20, 1000 / 144);
  expect(pattern(20, 1000 / 144)).toMatch(/^(x\.){10}$|^(\.x){10}$/);
});

test.each([
  [60, 120, 60], [60, 240, 60], [75, 120, 60], [75, 144, 72], [90, 144, 72], [100, 165, 82.5], [100, 180, 60],
])("moving a running effect from a %p Hz to a %p Hz screen brings it to %p frames per second", (from, to, rate) => {
  const { frames } = setupEffect(from);
  frames(20, 1000 / to);
  expect(Math.abs(frames(to * 2, 1000 / to) / 2 - rate)).toBeLessThanOrEqual(1);
});

test("a device that misses refreshes does not skip any more of them", () => {
  const { app, pattern } = setupEffect(120);
  // Each drawn frame takes 20 ms, so the next refresh it can use comes after 25 ms; an undrawn one costs nothing.
  let frames = "";
  for (let i = 0; i < 60; i++) frames += pattern(1, frames.endsWith("x") ? 25 : 1000 / 120);
  expect(frames.slice(1)).toBe("x".repeat(59));
  expect(app.draws).toBeGreaterThan(60);
});

test("a single animated frame asked for right after a draw waits for its turn instead of being dropped", () => {
  const { pixi, frames } = setup();
  frames(SETTLE, 1000 / 240);
  requestFrame(pixi);
  expect(frames(1, 1000 / 240)).toBe(1);
  requestAnimatedFrame(pixi);
  expect(Array.from({ length: 8 }, () => frames(1, 1000 / 240))).toEqual([0, 0, 0, 1, 0, 0, 0, 0]);
});

test.each([[180, 9], [240, 9], [360, 9], [240, 11]])("slow draws on a %p Hz screen, %p ms each, do not hide its refresh rate", (hz, drawMs) => {
  const refreshMs = 1000 / hz;
  const canvas = setup();
  canvas.ticker.add(() => requestAnimatedFrame(canvas.pixi));
  /** Draws per second, when the refreshes that pass during a draw are missed. */
  const rate = () => {
    let drew = 0;
    let draws = 0;
    let time = 0;
    while (time < 1000) {
      const step = drew ? Math.ceil(drawMs / refreshMs) * refreshMs : refreshMs;
      drew = canvas.frames(1, step);
      draws += drew;
      time += step;
    }
    return draws;
  };
  rate();
  expect(rate()).toBeLessThanOrEqual(62);
  // Panning draws every refresh, so nothing can be measured then.
  const pan = () => { canvas.map.x += 1; };
  canvas.ticker.add(pan);
  rate();
  canvas.ticker.remove(pan);
  expect(rate()).toBeLessThanOrEqual(62);
});

test("frame times in whole milliseconds, as in Safari and Firefox, do not change the rhythm", () => {
  const { pattern } = setupEffect(175);
  const at = (i: number) => Math.floor((i * 1000) / 175);
  let frames = "";
  for (let i = 1; i <= 60; i++) frames += pattern(1, at(i) - at(i - 1));
  expect(frames.slice(20)).toMatch(/^(x\.){20}$|^(\.x){20}$/);
});

test("an effect wakes a sleeping canvas and keeps it awake", () => {
  const { pixi, ticker, frames } = setup();
  frames(SETTLE);
  requestAnimatedFrame(pixi);
  expect(frames(1)).toBe(1);
  ticker.add(() => requestAnimatedFrame(pixi));
  expect(frames(240, 1000 / 240)).toBeGreaterThanOrEqual(60);
});

test("installing twice does not draw twice", () => {
  const { pixi, map, frames } = setup();
  renderOnChange(pixi);
  map.x = 9;
  expect(frames(1)).toBe(1);
});
