import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";

test("each token image loads on its own, once, and is retried without a request storm", () => {
  // Isolate browser globals and Pixi's loader from other suites.
  const result = spawnSync(process.execPath, ["--tsconfig-override", "tsconfig.app.json", resolve(import.meta.dir, "fixtures/tokenTextures.ts")], { encoding: "utf8" });
  expect(result.status, result.stderr).toBe(0);
  expect(result.stdout).toContain("Token textures verified");
}, 30_000);
