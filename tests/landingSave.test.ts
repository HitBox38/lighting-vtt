import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";

for (const scenario of [
  "double submit and lighting retry",
  "modal sign-in with image storage",
  "modal sign-in without image storage",
  "reload and cancel",
  "reload and reselect",
]) {
  test(`landing scene save — ${scenario}`, () => {
    const fixture = resolve(import.meta.dir, "fixtures/landingSave.tsx");
    const result = spawnSync(process.execPath, ["--tsconfig-override", "tsconfig.app.json", fixture, scenario], { encoding: "utf8" });
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain(`${scenario} verified`);
  }, 30_000);
}
