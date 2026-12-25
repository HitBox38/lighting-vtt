import { beforeEach, describe, expect, spyOn, test } from "bun:test";
import { DOMAdapter, RendererType, type Renderer } from "pixi.js";
import type { EffectDefinition } from "../shared/effects";
import { EFFECT_STARTERS } from "../shared/effectStarters";
import { compileEffect, effectRegistry } from "../src/lib/effects/effectRegistry";

const COMPLETION = 0x91b1;
const definition = (glsl = EFFECT_STARTERS[0].glsl): EffectDefinition => ({ ...EFFECT_STARTERS[0], glsl });
const polls = (count: number) => new Promise((resolve) => setTimeout(resolve, count * 8));

/** A driver that reports `done` in the background and records every read that would block the page. */
function setup({ parallel = true } = {}) {
  const driver = { done: false, lost: false, links: 0, blockingReads: 0, deleted: 0, fragment: "" };
  const read = (value: unknown) => {
    driver.blockingReads++;
    return driver.lost ? null : value;
  };
  const broken = () => driver.fragment.includes("nope");
  const gl = {
    VERTEX_SHADER: 1, FRAGMENT_SHADER: 2, COMPILE_STATUS: 3, LINK_STATUS: 4,
    getExtension: (name: string) => (parallel && name === "KHR_parallel_shader_compile" ? { COMPLETION_STATUS_KHR: COMPLETION } : null),
    isContextLost: () => driver.lost,
    createShader: (type: number) => ({ type }),
    createProgram: () => ({}),
    shaderSource: (shader: { type: number }, source: string) => { if (shader.type === 2) driver.fragment = source; },
    compileShader() {},
    attachShader() {},
    linkProgram: () => { driver.links++; },
    getShaderParameter: (shader: { type: number }) => read(shader.type === 1 || !broken()),
    getProgramParameter: (_: unknown, name: number) => (name === COMPLETION ? driver.lost || driver.done : read(!broken())),
    getShaderInfoLog: () => {
      const line = driver.fragment.split("\n").findIndex((text) => text.includes("nope")) + 1;
      return line ? `ERROR: 0:${line}: 'nope' : undeclared identifier\n` : "";
    },
    getProgramInfoLog: () => "",
    deleteProgram: () => { driver.deleted++; },
    deleteShader() {},
  };
  return { driver, renderer: { type: RendererType.WEBGL, gl } as unknown as Renderer };
}

beforeEach(() => {
  effectRegistry.clear();
  // Pixi asks a scratch context for its precision before it builds a program.
  const scratch = { HIGH_FLOAT: 1, FRAGMENT_SHADER: 2, getShaderPrecisionFormat: () => ({ precision: 23 }), getExtension: () => null };
  DOMAdapter.set({ ...DOMAdapter.get(), createCanvas: () => ({ getContext: () => scratch }) as never });
});

describe("WebGL compile in the background", () => {
  test("nothing blocks the page until the driver is done, and compiles overlap", async () => {
    const { driver, renderer } = setup();
    const results = Promise.all(["a", "b", "c"].map((key) => effectRegistry.get(key, renderer, definition())));
    await polls(3);
    expect(driver).toMatchObject({ links: 3, blockingReads: 0 });
    driver.done = true;
    expect((await results).map((result) => result.status)).toEqual(["ok", "ok", "ok"]);
    expect(driver.deleted).toBe(3);
    await effectRegistry.get("a", renderer, definition());
    expect(driver.links).toBe(3);
  });

  test("without the extension the status is read at once, with no timer", async () => {
    const { driver, renderer } = setup({ parallel: false });
    let status = "waiting";
    void compileEffect(renderer, definition()).then((result) => (status = result.status));
    // Promise callbacks run before any timer can.
    for (let i = 0; i < 20; i++) await Promise.resolve();
    expect(status).toBe("ok");
    expect(driver.blockingReads).toBeGreaterThan(0);
  });

  test("a broken shader reports the same author line with and without the extension", async () => {
    const source = "vec4 effectMain(EffectInput fx) {\n  return vec4(nope);\n}";
    for (const parallel of [true, false]) {
      const { driver, renderer } = setup({ parallel });
      driver.done = true;
      expect(await compileEffect(renderer, definition(source))).toEqual({
        status: "error",
        backend: "webgl",
        diagnostics: [{ severity: "error", message: "'nope' : undeclared identifier", line: 2, language: "glsl" }],
      });
      expect(driver.deleted).toBe(1);
    }
  });

  test("a compile that never finishes is read anyway after a bounded wait", async () => {
    const { driver, renderer } = setup();
    let now = 0;
    const clock = spyOn(performance, "now").mockImplementation(() => (now += 2_000));
    const result = await compileEffect(renderer, definition());
    clock.mockRestore();
    expect(result.status).toBe("ok");
    expect(driver.blockingReads).toBeGreaterThan(0);
  });

  test("a canvas closed during the wait does not break the effect on the next canvas", async () => {
    const closed = setup();
    const next = setup();
    const abandoned = effectRegistry.get("a", closed.renderer, definition());
    const joined = effectRegistry.get("a", next.renderer, definition());
    closed.driver.lost = true;
    next.driver.done = true;
    expect(await abandoned).toMatchObject({ status: "error", diagnostics: [{ message: "WebGL context is unavailable." }] });
    expect(closed.driver).toMatchObject({ blockingReads: 0, deleted: 1 });
    expect((await joined).status).toBe("ok");

    const closedAlone = setup();
    closedAlone.driver.lost = true;
    await effectRegistry.get("b", closedAlone.renderer, definition());
    expect((await effectRegistry.get("b", next.renderer, definition())).status).toBe("ok");
  });

  test("clear() and invalidate() during the wait drop the result", async () => {
    for (const drop of [() => effectRegistry.clear(), () => effectRegistry.invalidate("a")]) {
      const { driver, renderer } = setup();
      const stale = effectRegistry.get("a", renderer, definition());
      drop();
      driver.done = true;
      await stale;
      expect(effectRegistry.peek("a")).toBeUndefined();
      await effectRegistry.get("a", renderer, definition());
      expect(driver.links).toBe(2);
      effectRegistry.clear();
    }
  });
});
