import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";

test("refused preset saves, updates and deletes are taken back", () => {
  // Isolate backend mocks and browser globals from other suites.
  const result = spawnSync(process.execPath, ["--tsconfig-override", "tsconfig.app.json", resolve(import.meta.dir, "fixtures/presetRollback.ts")], { encoding: "utf8", cwd: resolve(import.meta.dir, "..") });
  expect(result.status, result.stderr).toBe(0);
  expect(result.stdout).toContain("Refused preset changes are taken back.");
}, 30_000);
