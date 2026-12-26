import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { getMapPreview } from "../src/components/templates/GameCanvas/helpers";

test("a thumbnail is a preview only when its address carries the map's size", () => {
  expect(getMapPreview("https://files.invalid/f/key#4096x2731")).toEqual({
    url: "https://files.invalid/f/key#4096x2731", width: 4096, height: 2731,
  });
  for (const address of [undefined, "", "https://files.invalid/f/key", "key#4096", "key#0x100", "key#100x0", "key#1.5x2", "key#-1x2"]) {
    expect(getMapPreview(address)).toBeNull();
  }
});

test("only the creator's editing view gets a preview, and the full map replaces it without moving the camera", () => {
  const fixture = resolve(import.meta.dir, "fixtures/mapPreview.ts");
  const result = spawnSync(process.execPath, ["--tsconfig-override", "tsconfig.app.json", fixture], { encoding: "utf8" });
  expect(result.status, result.stderr).toBe(0);
  expect(result.stdout).toContain("map preview verified");
}, 30_000);
