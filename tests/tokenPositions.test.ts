import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";

for (const scenario of ["load", "live", "autosave", "player-move", "player", "remote-move"]) {
  test(`token positions stay usable: ${scenario}`, () => {
    // Isolate backend mocks and browser globals from other suites.
    const result = spawnSync(process.execPath, ["--tsconfig-override", "tsconfig.app.json", resolve(import.meta.dir, "fixtures/tokenPositions.ts"), scenario], { encoding: "utf8" });
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain(`${scenario} verified`);
  });
}
