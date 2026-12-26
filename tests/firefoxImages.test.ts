import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";

const run = (browser: string) => {
  const fixture = resolve(import.meta.dir, "fixtures/firefoxImages.ts");
  const result = spawnSync(process.execPath, ["--tsconfig-override", "tsconfig.app.json", fixture, browser], { encoding: "utf8" });
  expect(result.status, result.stderr).toBe(0);
  return result.stdout;
};

test("Firefox decodes maps and tokens through an <img>, and failures still reach the scene", () => {
  expect(run("firefox")).toContain("Firefox verified");
}, 30_000);

test("other browsers keep Pixi's own loader and decode the file itself", () => {
  expect(run("other")).toContain("other browsers verified");
}, 30_000);
