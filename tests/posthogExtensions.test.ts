import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";

test("the installed PostHog SDK loads replay and surveys only after page load and consent", () => {
  // The SDK reads browser globals when imported, so give it its own process.
  const result = spawnSync(process.execPath, [resolve(import.meta.dir, "fixtures/posthogExtensions.ts")], { encoding: "utf8" });
  expect(result.status, result.stderr).toBe(0);
  expect(result.stdout).toContain("PostHog extension loading verified");
});
