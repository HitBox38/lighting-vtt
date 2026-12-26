import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";

test("moving tokens and effects does not re-render components that only use their actions", () => {
  // Isolate the minimal page and its globals from other suites.
  const result = spawnSync(process.execPath, ["--tsconfig-override", "tsconfig.app.json", resolve(import.meta.dir, "fixtures/canvasRenders.ts")], { encoding: "utf8" });
  expect(result.status, result.stderr).toBe(0);
  expect(result.stdout).toContain("canvas renders verified");
}, 30_000);
