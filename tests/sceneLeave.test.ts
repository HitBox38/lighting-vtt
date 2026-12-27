import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";

for (const scenario of ["library", "another-scene", "loading", "failure", "not-the-creator", "limited", "undo", "reload"]) {
  test(`edits survive leaving a scene: ${scenario}`, () => {
    // Isolate backend mocks and browser globals from other suites.
    const result = spawnSync(process.execPath, ["--tsconfig-override", "tsconfig.app.json", resolve(import.meta.dir, "fixtures/sceneLeave.ts"), scenario], { encoding: "utf8" });
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain(`${scenario} verified`);
  }, 30_000);
}
