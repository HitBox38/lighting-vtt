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
    for (let version = 1; version <= 33; version++) await ctx.db.insert("effectVersions", { ...definition, effectId: id, version, createdAt: 1, releasedAt: 1 });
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

test("the scene is read only when a ref needs the scene's permission", async () => {
  const t = convexTest(schema, modules);
  const definition = EFFECT_STARTERS[0];
  const { sceneId, open, secret, secondSecret, hidden, unseen } = await t.run(async (ctx) => {
    const add = async (visibility: "public" | "private" | "hidden") => {
      const id = await ctx.db.insert("effects", {
        authorId: "author", name: definition.name, description: definition.description, kind: definition.kind,
        visibility, latestVersion: 1, createdAt: 1, updatedAt: 1,
      });
      await ctx.db.insert("effectVersions", { ...definition, effectId: id, version: 1, createdAt: 1, releasedAt: 1 });
      return { effectId: id, version: 1 };
    };
    const [open, secret, secondSecret, hidden, unseen] = [await add("public"), await add("private"), await add("private"), await add("hidden"), await add("private")];
    const effects = [open, secret, secondSecret, hidden, unseen].map((ref, i) => ({ id: `pin-${i}`, ...ref, x: 0, y: 0, radius: 100, rotation: 0, params: {}, hidden: ref === unseen }));
    const players = [{ id: "player", playerName: "Player", characterName: "Hero", clerkUserId: "player", tokenInstanceIds: [] }];
    return { open, secret, secondSecret, hidden, unseen, sceneId: await ctx.db.insert("scenes", { creatorId: "author", name: "Table", mapUrl: "map", lights: [], mirrors: [], effects, presets: [], players, updatedAt: 1 }) };
  });
  const { _handler: handler } = getVersions as unknown as { _handler: (ctx: unknown, args: unknown) => Promise<unknown[]> };
  /** Runs the query as `subject` and counts how often it reads the scene document. */
  const read = (subject: string, refs: unknown[]) => t.withIdentity({ subject }).run(async (ctx) => {
    let sceneReads = 0;
    const db = new Proxy(ctx.db, { get: (target, key) => {
      const value = Reflect.get(target, key);
      if (key === "get") return (id: typeof sceneId) => { if (id === sceneId) sceneReads++; return target.get(id); };
      return typeof value === "function" ? value.bind(target) : value;
    } });
    const rows = await handler({ ...ctx, db, auth: { getUserIdentity: async () => ({ subject }) } }, { refs, sceneId });
    return { rows: rows.length, sceneReads };
  });
  expect(await read("player", [open])).toEqual({ rows: 1, sceneReads: 0 });
  expect(await read("author", [open, secret])).toEqual({ rows: 2, sceneReads: 0 });
  expect(await read("player", [open, secret, secondSecret])).toEqual({ rows: 3, sceneReads: 1 });
  // A hidden effect stays with its author, and a hidden instance stays with the DM.
  expect(await read("player", [hidden])).toEqual({ rows: 0, sceneReads: 0 });
  expect(await read("player", [unseen])).toEqual({ rows: 0, sceneReads: 1 });
  expect(await read("author", [hidden, unseen])).toEqual({ rows: 2, sceneReads: 0 });
  expect(await read("stranger", [open, secret, hidden, unseen])).toEqual({ rows: 1, sceneReads: 1 });
});
