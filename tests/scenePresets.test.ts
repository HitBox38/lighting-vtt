import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { convexTest } from "convex-test";
import { api } from "../convex/_generated/api";
import schema from "../convex/schema";

const modules = {
  "../convex/_generated/server.ts": () => import("../convex/_generated/server"),
  "../convex/scenes.ts": () => import("../convex/scenes"),
};

test("a page can read the scene without its presets, and only the creator reads those", async () => {
  const t = convexTest(schema, modules);
  const presets = [{ id: "dusk", name: "Dusk", lights: [], mirrors: [], effects: [] }];
  const id = await t.run((ctx) => ctx.db.insert("scenes", {
    creatorId: "dm", name: "Table", mapUrl: "map", lights: [], mirrors: [], presets, updatedAt: 1,
    players: [{ id: "p", clerkUserId: "player", playerName: "Player", characterName: "Hero", tokenInstanceIds: [] }],
  }));
  const dm = t.withIdentity({ subject: "dm" });
  const whole = await dm.query(api.scenes.getById, { id });
  expect(whole?.presets).toEqual(presets);
  expect(await dm.query(api.scenes.getById, { id, presets: false })).toEqual({ ...whole!, presets: [] });
  expect(await dm.query(api.scenes.getPresets, { id })).toEqual(presets);
  for (const caller of [t, t.withIdentity({ subject: "player" }), t.withIdentity({ subject: "stranger" })]) {
    expect(await caller.query(api.scenes.getPresets, { id })).toEqual([]);
  }
  await t.run((ctx) => ctx.db.delete(id));
  expect(await dm.query(api.scenes.getPresets, { id })).toEqual([]);
});

test("the page loads the presets once, with the scene", () => {
  // Isolate the mocks and browser globals from other suites.
  const result = spawnSync(process.execPath, ["--tsconfig-override", "tsconfig.app.json", resolve(import.meta.dir, "fixtures/scenePresets.ts")], { encoding: "utf8", cwd: resolve(import.meta.dir, "..") });
  expect(result.status, result.stderr).toBe(0);
  expect(result.stdout).toContain("Scene presets verified");
}, 30_000);
