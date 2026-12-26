import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";

for (const scenario of ["first-failure", "later-failure", "tabs", "filters"]) {
  test(`the effects page reports its catalog status correctly: ${scenario}`, () => {
    const result = spawnSync(process.execPath, ["--tsconfig-override", "tsconfig.app.json", resolve(import.meta.dir, "fixtures/effectCatalogStatus.ts"), scenario], { encoding: "utf8" });
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain(`${scenario} verified`);
  }, 30_000);
}
