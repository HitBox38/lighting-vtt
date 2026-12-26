import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";

test("a player who already joined can rejoin without entering names", () => {
  // Isolate backend mocks from other suites.
  const result = spawnSync(process.execPath, ["--tsconfig-override", "tsconfig.app.json", resolve(import.meta.dir, "fixtures/rejoinScene.ts")], { encoding: "utf8" });
  expect(result.status, result.stderr).toBe(0);
  expect(result.stdout).toContain("Rejoin verified.");
}, 30_000);
