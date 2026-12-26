import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { convexTest } from "convex-test";
import { ConvexError, getDocumentSize } from "convex/values";
import { api } from "../convex/_generated/api";
import schema from "../convex/schema";
import { MAX_SCENE_BYTES } from "../convex/lib/spamProtection";
import type { Light, LightPreset, Mirror, TokenInstance, TokenTemplate } from "../shared/index";
import type { EffectInstance } from "../shared/effects";
import { registerRateLimiter } from "./helpers/rateLimiter";

const modules = {
  "../convex/_generated/server.ts": () => import("../convex/_generated/server"),
  "../convex/scenes.ts": () => import("../convex/scenes"),
  "../convex/players.ts": () => import("../convex/players"),
};
let now = 0;
let clock: ReturnType<typeof spyOn<typeof Date, "now">>;
beforeEach(() => {
  now = Date.now();
  clock = spyOn(Date, "now").mockImplementation(() => now);
});
afterEach(() => { clock.mockRestore(); });

const many = <T,>(count: number, build: (index: number) => T): T[] => Array.from({ length: count }, (_, i) => build(i));
const light = (): Light => ({ id: crypto.randomUUID(), type: "conic", x: 1, y: 2, radius: 300, color: "#ffffff", intensity: 1, locked: false, hidden: false, coneAngle: 60, targetX: 3, targetY: 4 });
const mirror = (): Mirror => ({ id: crypto.randomUUID(), x1: 1, y1: 2, x2: 3, y2: 4, locked: false, fixedWidth: false, hidden: false });
const effect = (): EffectInstance => ({
  id: crypto.randomUUID(), effectId: "k".repeat(32), version: 3, x: 1, y: 2, radius: 300, rotation: 0,
  params: Object.fromEntries(many(8, (i) => [`parameter_${i}`, i % 2 ? "#ffffff" : i])), locked: false, hidden: false,
});
const token = (id: string = crypto.randomUUID()): TokenInstance => ({ id, templateId: crypto.randomUUID(), x: 1, y: 2, size: 22, hidden: false, initiative: 12 });
const template = (): TokenTemplate => ({ id: crypto.randomUUID(), name: "Goblin archer captain", imageUrl: `https://app.ufs.sh/f/${"k".repeat(48)}`, imageKey: "k".repeat(48), borderColor: "#ffffff" });
const content = { lights: [] as Light[], mirrors: [] as Mirror[], effects: [] as EffectInstance[], tokenTemplates: [] as TokenTemplate[], tokens: [] as TokenInstance[] };

async function setup(scene: { lights?: Light[]; tokens?: TokenInstance[]; presets?: LightPreset[]; effects?: EffectInstance[] } = {}) {
  const t = convexTest(schema, modules);
  await registerRateLimiter(t);
  const insert = (creatorId: string) => t.run((ctx) => ctx.db.insert("scenes", {
    creatorId, name: "Table", mapUrl: "map", lights: [], mirrors: [], presets: [], updatedAt: now,
    players: [
      { id: "p1", playerName: "One", characterName: "Hero", clerkUserId: "player-one", tokenInstanceIds: ["t1"] },
      { id: "p2", playerName: "Two", characterName: "Mage", clerkUserId: "player-two", tokenInstanceIds: ["t2"] },
    ],
    activePlayerIds: ["p1", "p2"],
    ...scene,
  }));
  const id = await insert("dm");
  return { t, id, insert, dm: t.withIdentity({ subject: "dm" }), base: { id, creatorId: "dm", ...content } };
}
async function rejection(run: Promise<unknown>): Promise<ConvexError<{ kind: string; retryAfter: number; message: string }>> {
  try { await run; } catch (error) {
    expect(error).toBeInstanceOf(ConvexError);
    return error as ConvexError<{ kind: string; retryAfter: number; message: string }>;
  }
  throw new Error("Expected a rejection");
}

test("a very large but realistic scene saves, with all of its presets", async () => {
  // Effect references already stored in the scene stay valid without a catalog lookup.
  const { t, id, dm, base } = await setup({ effects: [effect()] });
  const scene = {
    lights: many(100, light), mirrors: many(50, mirror), effects: many(32, effect),
    tokenTemplates: many(100, template), tokens: many(300, () => token()),
  };
  await dm.mutation(api.scenes.update, { ...base, ...scene });
  for (let i = 0; i < 8; i++) {
    await dm.mutation(api.scenes.savePreset, { id, creatorId: "dm", preset: {
      id: `preset-${i}`, name: "Night ambush", lights: many(100, light), mirrors: many(50, mirror), effects: many(32, effect),
    } });
  }
  const size = getDocumentSize((await t.run((ctx) => ctx.db.get(id)))!);
  expect(size).toBeGreaterThan(350 * 1024);
  expect(size).toBeLessThan(MAX_SCENE_BYTES);
});

test("saves that grow a scene past the size limit are rejected with a readable message", async () => {
  const { t, id, dm, base } = await setup();
  const tooMany = many(3000, light);
  const longText = { ...light(), id: "x".repeat(MAX_SCENE_BYTES) };
  for (const run of [
    dm.mutation(api.scenes.update, { ...base, lights: tooMany }),
    dm.mutation(api.scenes.update, { ...base, lights: [longText] }),
    dm.mutation(api.scenes.savePreset, { id, creatorId: "dm", preset: { id: "p", name: "x".repeat(MAX_SCENE_BYTES), lights: [], mirrors: [] } }),
    dm.mutation(api.players.updatePlayer, { sceneId: id, creatorId: "dm", playerId: "p1", tokenInstanceIds: many(20_000, () => crypto.randomUUID()) }),
  ]) {
    expect((await rejection(run)).data as unknown).toContain("This scene is too large to save");
  }
  const stored = (await t.run((ctx) => ctx.db.get(id)))!;
  expect(stored.lights).toEqual([]);
  expect(stored.presets).toEqual([]);
  await dm.mutation(api.scenes.update, { ...base, lights: [light()] });
});

test("a scene stored above the size limit still loads and accepts changes that do not grow it", async () => {
  const lights = many(3000, light);
  const presets = many(2, (i) => ({ id: `preset-${i}`, name: "Stored", lights: [light()], mirrors: [] }));
  const { t, id, dm, base } = await setup({ lights, presets, tokens: [token("t1")] });
  expect((await dm.query(api.scenes.getById, { id }))!.lights).toHaveLength(3000);

  const save = { ...base, lights, tokens: [token("t1")] };
  await expect(dm.mutation(api.scenes.update, { ...save, lights: [...lights, light()] })).rejects.toThrow("too large");
  // Same objects, new positions and an empty array for each field the old row lacked.
  const moved = lights.map((entry) => ({ ...entry, x: entry.x + 123.456 }));
  const stored = (await t.run((ctx) => ctx.db.get(id)))!;
  await dm.mutation(api.scenes.update, { ...save, lights: moved, tokens: stored.tokens! });
  await t.withIdentity({ subject: "player-one" }).mutation(api.players.moveToken, { sceneId: id, playerId: "p1", tokenId: "t1", x: 987.654, y: 3 });
  await dm.mutation(api.players.setPlayerActive, { sceneId: id, creatorId: "dm", playerId: "p1", active: false });
  await dm.mutation(api.players.setPlayerActive, { sceneId: id, creatorId: "dm", playerId: "p1", active: true });
  expect(await dm.mutation(api.players.createInviteCode, { sceneId: id, creatorId: "dm" })).toHaveLength(8);
  await dm.mutation(api.scenes.deletePreset, { id, creatorId: "dm", presetId: "preset-0" });
  const remaining = (await t.run((ctx) => ctx.db.get(id)))!.presets;
  // Another tab can ask to delete the same preset again.
  await dm.mutation(api.scenes.deletePreset, { id, creatorId: "dm", presetId: "preset-0" });
  expect((await t.run((ctx) => ctx.db.get(id)))!.presets).toEqual(remaining);
  await dm.mutation(api.scenes.update, { ...save, lights: moved.slice(0, 2400), tokens: stored.tokens! });
  expect((await t.run((ctx) => ctx.db.get(id)))!.lights).toHaveLength(2400);
});

test("scene names, map addresses and player names have length limits", async () => {
  const { t, id, dm } = await setup();
  const create = { creatorId: "dm", name: "Scene", mapUrl: "map" };
  await expect(dm.mutation(api.scenes.create, { ...create, name: "x".repeat(201) })).rejects.toThrow("at most 200");
  await expect(dm.mutation(api.scenes.create, { ...create, mapUrl: "x".repeat(2049) })).rejects.toThrow("too long");
  await dm.mutation(api.scenes.create, { ...create, name: "x".repeat(200) });

  const player = { sceneId: id, creatorId: "dm", playerId: "p1" };
  await expect(dm.mutation(api.players.updatePlayer, { ...player, playerName: "x".repeat(101) })).rejects.toThrow("at most 100");
  // A longer name saved earlier must not block editing the other field.
  await t.run(async (ctx) => {
    const scene = (await ctx.db.get(id))!;
    await ctx.db.patch(id, { players: scene.players!.map((p) => p.id === "p1" ? { ...p, playerName: "y".repeat(150) } : p) });
  });
  await dm.mutation(api.players.updatePlayer, { ...player, playerName: "y".repeat(150), characterName: "Renamed" });
  await expect(dm.mutation(api.players.setPlayerActive, { sceneId: id, creatorId: "dm", playerId: "unknown", active: true })).rejects.toThrow("Player not found");
});

test("autosave at full speed in three tabs is never limited", async () => {
  const { id, dm, base } = await setup();
  for (let i = 0; i < 300; i++) {
    for (let tab = 0; tab < 3; tab++) await dm.mutation(api.scenes.update, base);
    if (i % 5 === 0) await dm.mutation(api.players.setPlayerActive, { sceneId: id, creatorId: "dm", playerId: "p1", active: i % 2 === 0 });
    now += 2000;
  }
});

test("scene edits share one budget per DM across scenes and report when to retry", async () => {
  const { t, id, insert, dm, base } = await setup();
  const second = await insert("dm");
  const otherId = await insert("other-dm");
  const other = t.withIdentity({ subject: "other-dm" });

  // Rejected callers spend nothing, neither theirs nor the owner's.
  for (let i = 0; i < 130; i++) {
    await expect(other.mutation(api.scenes.update, { ...base, creatorId: "other-dm" })).rejects.toThrow("Unauthorized");
  }
  for (let i = 0; i < 60; i++) {
    await dm.mutation(api.scenes.update, base);
    await dm.mutation(api.scenes.update, { ...base, id: second });
  }
  const preset = { id: "preset", name: "Preset", lights: [], mirrors: [] };
  const target = { sceneId: id, creatorId: "dm" };
  for (const run of [
    dm.mutation(api.scenes.update, { ...base, id: second }),
    dm.mutation(api.scenes.savePreset, { id, creatorId: "dm", preset }),
    dm.mutation(api.scenes.deletePreset, { id, creatorId: "dm", presetId: "preset" }),
    dm.mutation(api.players.updatePlayer, { ...target, playerId: "p1", playerName: "New" }),
    dm.mutation(api.players.setPlayerActive, { ...target, playerId: "p1", active: false }),
    dm.mutation(api.players.removePlayer, { ...target, playerId: "p1" }),
    dm.mutation(api.players.createInviteCode, target),
    dm.mutation(api.players.regenerateInviteCode, target),
  ]) {
    const { data } = await rejection(run);
    expect(data).toMatchObject({ kind: "RateLimited", message: expect.stringContaining("Try again in") });
    expect(data.retryAfter).toBeGreaterThan(0);
  }
  await other.mutation(api.scenes.update, { ...base, id: otherId, creatorId: "other-dm" });

  // convex-test can run a transaction up to 1 ms ahead of the frozen clock.
  now += (await rejection(dm.mutation(api.scenes.update, base))).data.retryAfter + 1;
  await dm.mutation(api.scenes.update, base);
});

test("token moves allow steady play and limit each player separately", async () => {
  const { t, id } = await setup({ tokens: [token("t1"), token("t2")] });
  const one = t.withIdentity({ subject: "player-one" });
  const move = { sceneId: id, playerId: "p1", tokenId: "t1", x: 1, y: 1 };
  for (let i = 0; i < 180; i++) {
    await one.mutation(api.players.moveToken, { ...move, x: i });
    now += 1000;
  }
  for (let i = 0; i < 60; i++) await one.mutation(api.players.moveToken, { ...move, x: i });
  const { data } = await rejection(one.mutation(api.players.moveToken, move));
  expect(data.kind).toBe("RateLimited");
  // An impostor is refused before any budget is read.
  await expect(t.withIdentity({ subject: "player-two" }).mutation(api.players.moveToken, move)).rejects.toThrow("PLAYER_AUTH_REQUIRED");
  await t.withIdentity({ subject: "player-two" }).mutation(api.players.moveToken, { ...move, playerId: "p2", tokenId: "t2" });
  now += data.retryAfter + 1;
  await one.mutation(api.players.moveToken, move);
});

test("all tables of one DM share a move budget", async () => {
  const { t, id } = await setup();
  const players = many(11, (i) => ({ id: `p${i}`, playerName: "P", characterName: "C", clerkUserId: `user-${i}`, tokenInstanceIds: [`t${i}`] }));
  await t.run((ctx) => ctx.db.patch(id, { players, activePlayerIds: players.map((p) => p.id), tokens: many(11, (i) => token(`t${i}`)) }));
  const move = (i: number) => t.withIdentity({ subject: `user-${i}` })
    .mutation(api.players.moveToken, { sceneId: id, playerId: `p${i}`, tokenId: `t${i}`, x: 1, y: 1 });
  for (let i = 0; i < 10; i++) for (let n = 0; n < 60; n++) await move(i);
  expect((await rejection(move(10))).data.kind).toBe("RateLimited");
  now += 1000;
  await move(10);
});
