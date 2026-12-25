import { expect, spyOn, test } from "bun:test";
import { Graphics } from "pixi.js";
import { lightSchema, mirrorSchema, type Light, type Mirror } from "../shared/index";
import { drawLights } from "../src/components/organisms/LightingLayer/drawLights";
import { getReflectionData } from "../src/lib/reflection/getReflectionData";

const light = (id: string, x: number, extra: object = {}): Light =>
  lightSchema.parse({ id, type: "radial", x, y: 100, radius: 200, color: "#ffffff", intensity: 1, ...extra });
const mirror = (id: string, x: number): Mirror => mirrorSchema.parse({ id, x1: x, y1: 0, x2: x + 50, y2: 200 });

/** Every shape in the mask. The mask is a stencil, so their order and their Graphics do not matter. */
const shapes = (...graphics: Graphics[]) =>
  graphics.flatMap((g) => g.context.instructions.map((instruction) => {
    const { path } = instruction.data as { path: { instructions: Array<{ action: string; data: unknown[] }> } };
    return JSON.stringify(path.instructions.map(({ action, data }) => [action, data]));
  })).sort();

test("dragging a light redraws only that light after the first step", () => {
  const [still, moving] = [new Graphics(), new Graphics()];
  const others = [light("b", 500), light("c", 900)];
  const draw = (lights: Light[]) => drawLights(still, moving, lights, new Map());
  draw([light("a", 0), ...others]);
  expect([shapes(still).length, shapes(moving).length]).toEqual([3, 0]);
  draw([light("a", 1), ...others]);
  expect([shapes(still).length, shapes(moving).length]).toEqual([2, 1]);
  const rebuilt = spyOn(still, "clear");
  for (let x = 2; x < 20; x++) draw([light("a", x), ...others]);
  expect(rebuilt).not.toHaveBeenCalled();
  expect(shapes(moving)[0]).toContain("[19,100,200");
});

test("after any run of edits the mask holds the same shapes as one drawn from scratch", () => {
  let seed = 7;
  const random = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
  const [still, moving] = [new Graphics(), new Graphics()];
  let mirrors = [mirror("m0", 150), mirror("m1", 420), mirror("m2", 3000)];
  let lights = [0, 200, 400, 2900].map((x, i) => light(`l${i}`, x));
  let removed: Light | undefined;
  for (let step = 0; step < 400; step++) {
    const at = random(lights.length);
    const edit = random(8);
    if (edit < 3) lights = lights.map((l, i) => (i === at ? { ...l, x: l.x + random(41) - 20 } : l));
    else if (edit === 3) lights = lights.map((l, i) => (i === at ? { ...l, radius: 1 + random(400) } : l));
    else if (edit < 6) {
      const [target, dx] = [random(3), random(41) - 20];
      mirrors = mirrors.map((m, i) => (i === target ? { ...m, x1: m.x1 + dx, x2: m.x2 + dx } : m));
    } else if (edit === 6) mirrors = mirrors.map((m, i) => (i === at % 3 ? { ...m, hidden: !m.hidden } : m));
    else if (removed) [lights, removed] = [[...lights, removed], undefined];
    else [removed, lights] = [lights[at], lights.filter((_, i) => i !== at)];

    drawLights(still, moving, lights, getReflectionData(lights, mirrors));
    const [fresh, none] = [new Graphics(), new Graphics()];
    const copies = lights.map((l) => ({ ...l }));
    drawLights(fresh, none, copies, getReflectionData(copies, mirrors.map((m) => ({ ...m }))));
    expect(shapes(still, moving)).toEqual(shapes(fresh));
  }
});
