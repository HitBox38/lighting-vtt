import { expect, test } from "bun:test";
import { convexTest } from "convex-test";
import { ConvexError } from "convex/values";
import { api } from "../convex/_generated/api";
import { getVersions } from "../convex/effects";
import schema from "../convex/schema";
import { EFFECT_STARTERS } from "../shared/effectStarters";
import { EFFECT_LIMITS, sanitizeEffectInstances } from "../shared/effects";

const modules = {
  "../convex/_generated/server.ts": () => import("../convex/_generated/server"),
  "../convex/effects.ts": () => import("../convex/effects"),
};

test("a full scene's worth of effect versions resolves in one request, repeats included", async () => {
  const t = convexTest(schema, modules);
  const definition = EFFECT_STARTERS[0];
  const effectId = await t.run(async (ctx) => {
    const id = await ctx.db.insert("effects", {
      authorId: "author", name: definition.name, description: definition.description, kind: definition.kind,
      visibility: "public", latestVersion: 33, createdAt: 1, updatedAt: 1,
    });
    for (let version = 1; version <= 33; version++) await ctx.db.insert("effectVersions", { ...definition, effectId: id, version, createdAt: 1 });
    return id;
  });
  const refs = Array.from({ length: EFFECT_LIMITS.maxInstancesPerScene }, (_, i) => ({ effectId, version: i + 1 }));
  expect(await t.query(api.effects.getVersions, { refs: [...refs, ...refs] })).toHaveLength(32);
  await expect(t.query(api.effects.getVersions, { refs: [...refs, { effectId, version: 33 }] })).rejects.toThrow("at most 32");
});

test("a request for too many distinct versions is refused before anything is read", async () => {
  const unusable = new Proxy({}, { get: () => { throw new Error("The request was not refused first"); } });
  const { _handler: handler } = getVersions as unknown as { _handler: (ctx: unknown, args: unknown) => Promise<unknown> };
  const refs = Array.from({ length: 33 }, (_, i) => ({ effectId: "effect", version: i + 1 }));
  await expect(handler(unusable, { refs })).rejects.toBeInstanceOf(ConvexError);
});

test("the client never holds more effects than one request may resolve", () => {
  const stored = Array.from({ length: 40 }, (_, i) => ({
    id: `effect-${i}`, effectId: "effect", version: i + 1, x: 0, y: 0, radius: 100, rotation: 0, params: {},
  }));
  expect(sanitizeEffectInstances(stored)).toHaveLength(EFFECT_LIMITS.maxInstancesPerScene);
});
