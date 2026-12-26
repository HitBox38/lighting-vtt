import { expect, test } from "bun:test";
import { lightSchema } from "../shared/index";
import { aim, aimAt, direction, initialLights, maxFileSize, moveLight, onMap, torch, validateMap } from "../src/pages/LandingPage/components/mapLights";
import { mirrorAngle, reflectAt, seal } from "../src/pages/LandingPage/components/mirror";

test("both orientations use original pixels and produce lights the scene accepts", () => {
  for (const size of [{ width: 4096, height: 1024 }, { width: 900, height: 1600 }]) {
    const [first, second] = initialLights(size);
    expect(first.x).toBeCloseTo(size.width * 0.3);
    expect(second.y).toBeCloseTo(size.height * 0.61);
    expect(first.radius).toBeCloseTo(Math.min(size.width, size.height) * 0.225);
    for (const light of [first, second]) {
      expect(lightSchema.parse(light)).toEqual(light);
      expect(light.locked || light.hidden).toBe(false);
    }
    expect(onMap({ x: -5, y: Infinity }, size)).toEqual({ x: 0, y: size.height });
  }
});

test("dragging a spotlight preserves its direction and radius, conversion removes cone-only fields", () => {
  const [first] = initialLights({ width: 1200, height: 900 });
  const spotlight = aim(first, -39);
  const moved = moveLight(spotlight, { x: 741, y: 12 });
  if (moved.type !== "conic") throw new Error("Lost spotlight");
  expect(direction(moved)).toBe(-39);
  expect(Math.hypot(moved.x - moved.targetX, moved.y - moved.targetY)).toBeCloseTo(first.radius);
  expect(lightSchema.parse(moved)).toEqual(moved);
  expect(lightSchema.parse(torch(moved))).toEqual({ ...first, x: 741, y: 12 });
});

test("aiming a spotlight on the map follows the pointer without moving the lamp or resizing the beam", () => {
  const lamp = aim(initialLights({ width: 800, height: 600 })[0], 60);
  expect(aimAt(lamp, lamp)).toBe(lamp);
  for (const [dx, dy, angle] of [[100, 0, 0], [-10, 10, 135], [0, -20, -90], [-1, -1, -135]]) {
    const updated = aimAt(lamp, { x: lamp.x + dx, y: lamp.y + dy });
    expect(direction(updated)).toBe(angle);
    expect(torch(updated)).toEqual(torch(lamp));
    expect(lightSchema.parse(updated)).toEqual(updated);
  }
});

test("dragging either end of the mirror across vertical stays at the lower limit", () => {
  for (const dx of [-1, 0, 1]) {
    expect(mirrorAngle(dx, -60)).toBe(-58);
    expect(mirrorAngle(dx, 60)).toBe(-58);
  }
  expect(mirrorAngle(10, -10)).toBe(-45);
  expect(mirrorAngle(-10, 10)).toBe(-45);
  expect(mirrorAngle(10, 1)).toBe(-2);
});

test("the opening mirror setting misses, the seal is reachable by keyboard and the entire range reflects", () => {
  expect(reflectAt(-34).hit).toBe(false);
  expect(reflectAt(-17)).toEqual({ hit: true, end: seal });
  for (let angle = -58; angle <= -2; angle++) {
    const { end, hit } = reflectAt(angle);
    expect(Number.isFinite(end.x + end.y)).toBe(true);
    expect(hit).toBe(angle >= -20 && angle <= -15);
  }
});

test("the picker checks the declared type, file signature and inclusive 4 MB limit before decoding", async () => {
  const webp = new File(["RIFF1234WEBP"], "test.webp", { type: "image/webp" });
  const jpeg = new File([new Uint8Array([0xff, 0xd8, 0xff])], "test.jpeg", { type: "image/jpeg" });
  const bytes = new Uint8Array(maxFileSize);
  bytes.set([137, 80, 78, 71, 13, 10, 26, 10]);
  const png = new File([bytes], "test.png", { type: "image/png" });
  for (const file of [webp, jpeg, png]) expect(await validateMap(file)).toBeUndefined();
  expect(await validateMap(new File([png, "a"], "large.png", { type: "image/png" }))).toContain("4 MB");
  for (const file of [
    new File([webp], "wrong.png", { type: "image/png" }),
    new File(["<svg/>"], "vector.webp", { type: "image/webp" }),
    new File([png], "wrong.txt", { type: "text/plain" }),
  ]) expect(await validateMap(file)).toContain("PNG");
});
