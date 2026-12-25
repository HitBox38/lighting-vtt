import { expect, test } from "bun:test";
import { lightSchema, mirrorSchema, type Light, type Mirror } from "../shared/index";
import { getReflectionData } from "../src/lib/reflection/getReflectionData";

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
  // The cached result equals a trace from scratch: a copied mirrors array has no cache.
  expect(after).toEqual(getReflectionData([a, moved, c], [...mirrors]));
});

test("a changed mirror retraces every light, and hidden items cast nothing", () => {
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
