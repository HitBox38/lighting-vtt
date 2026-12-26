import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";

for (const scenario of [
  "last scene is kept",
  "closed scenes within the limit",
  "at most one closed scene over the limit",
  "straight to another scene",
  "previous scene's tokens at first",
  "smaller copies of token images",
  "load in flight",
  "failed load",
  "strict mode",
  "closed before the app started",
  "blob: map",
  "Pixi tears an app down as expected",
  "destroyed event without a destroyed app",
  "no list of running loads",
]) {
  test(`images of a closed scene are released: ${scenario}`, () => {
    // Isolate the React mock and browser globals from other suites.
    const result = spawnSync(process.execPath, ["--tsconfig-override", "tsconfig.app.json", resolve(import.meta.dir, "fixtures/sceneImages.ts"), scenario], { encoding: "utf8" });
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain(`${scenario} verified`);
  }, 30_000);
}
