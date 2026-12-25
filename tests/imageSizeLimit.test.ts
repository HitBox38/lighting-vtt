import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";

test("a map too large for the graphics limit or a token larger than it can be drawn is shrunk without moving the scene, and any other image is left alone", () => {
  const fixture = resolve(import.meta.dir, "fixtures/imageSizeLimit.ts");
  const result = spawnSync(process.execPath, ["--tsconfig-override", "tsconfig.app.json", fixture], { encoding: "utf8" });
  expect(result.status, result.stderr).toBe(0);
  expect(result.stdout).toContain("image size limit verified");
}, 30_000);
