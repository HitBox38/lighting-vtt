import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";

test("a cancelled map never returns, and a new scene takes its map from memory once", () => {
  const fixture = resolve(import.meta.dir, "fixtures/localMap.ts");
  const result = spawnSync(process.execPath, ["--tsconfig-override", "tsconfig.app.json", fixture], { encoding: "utf8" });
  expect(result.status, result.stderr).toBe(0);
  expect(result.stdout).toContain("local maps verified");
}, 30_000);
