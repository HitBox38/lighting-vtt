import { expect, test } from "bun:test";
import { lightSchema, mirrorSchema, type Light, type Mirror } from "../shared/index";
import { getReflectionData } from "../src/lib/reflection/getReflectionData";
import { generateRadialRays, traceRay } from "../src/lib/reflection/rayTrace";

const light = (id: string, x: number, extra: object = {}): Light =>
  lightSchema.parse({ id, type: "radial", x, y: 100, radius: 300, color: "#ffffff", intensity: 1, ...extra });
const mirror = (id: string, x1: number): Mirror => mirrorSchema.parse({ id, x1, y1: 0, x2: x1 + 50, y2: 200 });

test("moving one light keeps every other light's traced data", () => {
  const mirrors = [mirror("m1", 150), mirror("m2", 400)];
  const [a, b, c] = [light("a", 10), light("b", 200), light("c", 380)];
  const before = getReflectionData([a, b, c], mirrors);
  const moved = { ...b, x: 230 };
  const after = getReflectionData([a, moved, c], mirrors);
  expect(after.get("a")).toBe(before.get("a")!);
  expect(after.get("c")).toBe(before.get("c")!);
  expect(after.get("b")).not.toEqual(before.get("b"));
  // The cached result equals a trace from scratch: a copied light has no cache.
  expect(after).toEqual(getReflectionData([{ ...a }, { ...moved }, { ...c }], mirrors));
});

test("a changed mirror retraces only the lights that reach it", () => {
  const mirrors = [mirror("m1", 150), mirror("m2", 2000)];
  const [near, far] = [light("near", 10), light("far", 2100)];
  const before = getReflectionData([near, far], mirrors);
  const after = getReflectionData([near, far], [{ ...mirrors[0], x1: 120, x2: 180 }, mirrors[1]]);
  expect(after.get("near")).not.toEqual(before.get("near"));
  expect(after.get("far")).toBe(before.get("far")!);
  // A mirror that comes within reach bends the light, and one that leaves lets it pass again.
  const arrived = getReflectionData([far], [mirror("m1", 2200), mirrors[1]]).get("far")!;
  expect(arrived.reflectionSegments.length).toBeGreaterThan(before.get("far")!.reflectionSegments.length);
  expect(getReflectionData([far], mirrors).get("far")).toEqual(before.get("far")!);
});

test("a changed mirror changes the light it reaches, and hidden items cast nothing", () => {
  const mirrors = [mirror("m1", 150), mirror("m2", 400)];
  const lights = [light("a", 10), light("b", 200)];
  const before = getReflectionData(lights, mirrors);
  expect(before.get("a")!.hasReflections).toBe(true);
  const after = getReflectionData(lights, [{ ...mirrors[0], x1: 120, x2: 180 }, mirrors[1]]);
  expect(after.get("a")).not.toEqual(before.get("a"));
  const unlit = getReflectionData([{ ...lights[0], hidden: true }], mirrors).get("a")!;
  expect(unlit).toEqual({ reflectionSegments: [], allSegments: [], hasReflections: false, primaryPolygon: [] });
  expect(getReflectionData(lights, mirrors.map((m) => ({ ...m, hidden: true }))).get("a")!.hasReflections).toBe(false);
});

test("leaving out mirrors beyond a light's reach never changes a ray", () => {
  let seed = 11;
  const random = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
  for (let scene = 0; scene < 60; scene++) {
    const lamp = light("a", random(800), { y: random(800), radius: 20 + random(500) });
    const mirrors = Array.from({ length: 12 }, (_, i) => {
      const [x1, y1] = [random(800), random(800)];
      return mirrorSchema.parse({ id: `m${i}`, x1, y1, x2: x1 + random(300) - 150, y2: y1 + random(300) - 150 });
    });
    expect(getReflectionData([lamp], mirrors).get("a")!.allSegments)
      .toEqual(generateRadialRays(lamp).flatMap((ray) => traceRay(ray, mirrors, lamp.radius, 1)));
  }
});
