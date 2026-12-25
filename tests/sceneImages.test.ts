import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";

for (const scenario of ["after the app is destroyed", "shared token", "same scene again", "load in flight", "failed load", "strict mode", "closed before the app started"]) {
  test(`images of a closed scene are released: ${scenario}`, () => {
    // Isolate the React mock and browser globals from other suites.
    const result = spawnSync(process.execPath, ["--tsconfig-override", "tsconfig.app.json", resolve(import.meta.dir, "fixtures/sceneImages.ts"), scenario], { encoding: "utf8" });
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain(`${scenario} verified`);
  }, 30_000);
}
