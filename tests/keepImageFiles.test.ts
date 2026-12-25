import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";

test("an unloaded map opens again without the network, within a size limit", () => {
  // Isolate Pixi's adapter and the fake network from other suites.
  const fixture = resolve(import.meta.dir, "fixtures/keepImageFiles.ts");
  const result = spawnSync(process.execPath, ["--tsconfig-override", "tsconfig.app.json", fixture], { encoding: "utf8" });
  expect(result.status, result.stderr).toBe(0);
  expect(result.stdout).toContain("kept image files verified");
}, 30_000);
