import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { Container, Graphics, Ticker, UPDATE_PRIORITY, updateRenderGroupTransforms, type Application, type RenderGroup } from "pixi.js";
import { MAX_IDLE_MS, renderOnChange, requestFrame } from "../src/lib/renderOnChange";

let now = 0;
let clock: ReturnType<typeof spyOn<typeof performance, "now">>;
beforeEach(() => {
  now = 1000;
  clock = spyOn(performance, "now").mockImplementation(() => now);
});
afterEach(() => { clock.mockRestore(); });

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
    stage, ticker, renderer: { width: 800, height: 600, resolution: 1 }, draws: 0,
    render() {
      this.draws++;
      stage.enableRenderGroup();
      drawn(stage.renderGroup);
    },
  };
  ticker.add(app.render, app, UPDATE_PRIORITY.LOW);
  const pixi = app as unknown as Application;
  renderOnChange(pixi);
  /** Draws made over `count` display refreshes at 60 Hz. */
  const frames = (count: number) => {
    const before = app.draws;
    for (let i = 0; i < count; i++) ticker.update(now += 1000 / 60);
    return app.draws - before;
  };
  frames(1);
  return { app, pixi, stage, map, token, ticker, frames };
}

test("an unchanged canvas is redrawn only as a safety net", () => {
  const { frames } = setup();
  const seconds = 10;
  expect(frames(60 * seconds)).toBeLessThanOrEqual((seconds * 1000) / MAX_IDLE_MS);
});

test("every kind of stage change is drawn on the next frame, once", () => {
  const { app, map, token, frames } = setup();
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
    "move inside a nested render group": () => nested.children[0].position.set(3, 3),
    remove: () => { map.removeChild(nested); },
    resize: () => { app.renderer.width = 801; },
    density: () => { app.renderer.resolution = 2; },
  };
  for (const [name, change] of Object.entries(changes)) {
    change();
    expect([name, frames(1)]).toEqual([name, 1]);
    expect([name, frames(5)]).toEqual([name, 0]);
  }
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
