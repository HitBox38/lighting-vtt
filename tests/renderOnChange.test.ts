import { EventEmitter } from "node:events";
import { afterEach, beforeEach, expect, jest, spyOn, test } from "bun:test";
import { Container, Graphics, Ticker, UPDATE_PRIORITY, updateRenderGroupTransforms, type Application, type RenderGroup } from "pixi.js";
import { AWAKE_MS, renderOnChange, requestFrame, SAFETY_DRAW_MS, setPaused } from "../src/lib/renderOnChange";

let now = 0;
let clock: ReturnType<typeof spyOn<typeof performance, "now">>;
/** Animation frames the page has asked for, as the browser would hold them. */
let queued = new Map<number, FrameRequestCallback>();
let frameId = 0;
const newPage = () => Object.assign(new EventTarget(), { hidden: false });
let page = newPage();
const real = { document: globalThis.document, raf: globalThis.requestAnimationFrame, caf: globalThis.cancelAnimationFrame, autoStart: Ticker.system.autoStart };
beforeEach(() => {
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
  jest.useFakeTimers();
});
afterEach(() => {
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

/** Runs `count` display refreshes at 60 Hz and returns how many of them the page asked for. */
function refresh(count: number) {
  let asked = 0;
  for (let i = 0; i < count; i++) {
    now += 1000 / 60;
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
function setup() {
  const stage = new Container();
  const map = new Container();
  const token = new Graphics().rect(0, 0, 10, 10).fill(0xffffff);
  stage.addChild(map);
  map.addChild(token);
  const ticker = new Ticker();
  const app = {
    stage, ticker, renderer: new EventEmitter(), canvas: new EventTarget(), draws: 0,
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
  /** Draws made over `count` display refreshes at 60 Hz. */
  const frames = (count: number) => {
    const before = app.draws;
    refresh(count);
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

test("installing twice does not draw twice", () => {
  const { pixi, map, frames } = setup();
  renderOnChange(pixi);
  map.x = 9;
  expect(frames(1)).toBe(1);
});
