import { afterEach, beforeEach, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { convexTest } from "convex-test";
import { api, internal } from "../convex/_generated/api";
import * as players from "../convex/players";
import * as scenes from "../convex/scenes";
import schema from "../convex/schema";
import { withTokenMoves } from "../shared/index";
import { registerRateLimiter } from "./helpers/rateLimiter";

const modules = {
  "../convex/_generated/server.ts": () => import("../convex/_generated/server"),
  "../convex/players.ts": () => import("../convex/players"),
  "../convex/scenes.ts": () => import("../convex/scenes"),
};

beforeEach(() => { process.env.SPLIT_TOKEN_MOVES = "true"; });
afterEach(() => { delete process.env.SPLIT_TOKEN_MOVES; });

async function setup() {
  const t = convexTest(schema, modules);
  await registerRateLimiter(t);
  const tokens = ["hero", "goblin", "secret"].map((id) => ({ id, templateId: "template", x: 0, y: 0, ...(id === "secret" ? { hidden: true } : {}) }));
  const sceneId = await t.run((ctx) => ctx.db.insert("scenes", {
    creatorId: "dm", name: "Table", mapUrl: "https://example.com/map.png", lights: [], mirrors: [], effects: [], presets: [], tokenTemplates: [], tokens, updatedAt: 1,
    players: [{ id: "p", clerkUserId: "player", playerName: "Player", characterName: "Hero", tokenInstanceIds: ["hero"] }], activePlayerIds: ["p"],
  }));
  const dm = t.withIdentity({ subject: "dm" });
  const player = t.withIdentity({ subject: "player" });
  const stored = async () => (await t.run((ctx) => ctx.db.get(sceneId)))!;
  const row = async () => (await t.run((ctx) => ctx.db.query("tokenMoves").first()))!;
  /** What a new tab puts together must equal what a tab from before the change gets, for everyone. */
  const seen = async () => {
    for (const caller of [dm, player]) {
      const split = await caller.query(api.scenes.getById, { id: sceneId, positions: false });
      const moves = await caller.query(api.players.getTokenMoves, { sceneId });
      expect(withTokenMoves(split!, moves)).toEqual((await caller.query(api.scenes.getById, { id: sceneId }))!);
    }
    return Object.fromEntries((await dm.query(api.scenes.getById, { id: sceneId }))!.tokens!.map(({ id, x }) => [id, x]));
  };
  const save = async (xs: Record<string, number>, change: object = {}) => {
    const base = { lights: [], mirrors: [], effects: [], tokenTemplates: [], tokens: tokens.map((token) => ({ ...token, x: xs[token.id] })) };
    await dm.mutation(api.scenes.update, { id: sceneId, creatorId: "dm", ...base, ...change });
  };
  const move = (x: number) => player.mutation(api.players.moveToken, { sceneId, playerId: "p", tokenId: "hero", x, y: 0 });
  return { t, sceneId, dm, player, stored, row, seen, save, move };
}

const light = { id: "light", type: "radial" as const, x: 0, y: 0, radius: 1, color: "#ffffff", intensity: 1 };

test("moves by the DM and players show up for everyone without rewriting the scene", async () => {
  const { stored, seen, save, move } = await setup();
  const before = await stored();
  await save({ hero: 0, goblin: 5, secret: 6 });
  await move(7);
  await save({ hero: 7, goblin: 8, secret: 6 });
  expect(await stored()).toEqual(before);
  expect(await seen()).toEqual({ hero: 7, goblin: 8, secret: 6 });
});

test("every mutation keeps the moves, also right after switching off", async () => {
  const mutations = Object.entries({ ...players, ...scenes }).filter(([, fn]) => "isMutation" in fn && "isPublic" in fn).map(([name]) => name);
  for (const split of ["true", "false"]) {
    process.env.SPLIT_TOKEN_MOVES = "true";
    const { t, sceneId, dm, row, seen, save, move } = await setup();
    const own = { sceneId, creatorId: "dm" };
    const preset = { id: "preset", name: "Preset", lights: [], mirrors: [] };
    let inviteCode = "", newPlayer = "";
    const other = t.withIdentity({ subject: "new" });
    const changes: Record<string, () => Promise<unknown>> = {
      dmHeartbeat: () => dm.mutation(api.players.dmHeartbeat, own),
      createInviteCode: async () => { inviteCode = await dm.mutation(api.players.createInviteCode, own); },
      joinScene: async () => { newPlayer = await other.mutation(api.players.joinScene, { sceneId, inviteCode, playerName: "New", characterName: "New" }); },
      removePlayer: () => dm.mutation(api.players.removePlayer, { ...own, playerId: newPlayer }),
      removeBookmark: async () => other.mutation(api.players.removeBookmark, { bookmarkId: (await t.run((ctx) => ctx.db.query("playerSceneBookmarks").first()))!._id }),
      regenerateInviteCode: () => dm.mutation(api.players.regenerateInviteCode, own),
      disableInvites: () => dm.mutation(api.players.disableInvites, own),
      updatePlayer: () => dm.mutation(api.players.updatePlayer, { ...own, playerId: "p", playerName: "Renamed" }),
      setPlayerActive: () => dm.mutation(api.players.setPlayerActive, { ...own, playerId: "p", active: true }),
      savePreset: () => dm.mutation(api.scenes.savePreset, { id: sceneId, creatorId: "dm", preset }),
      deletePreset: () => dm.mutation(api.scenes.deletePreset, { id: sceneId, creatorId: "dm", presetId: "preset" }),
      create: () => dm.mutation(api.scenes.create, { creatorId: "dm", name: "Another", mapUrl: "https://example.com/map.png" }),
      moveToken: () => move(100),
      update: async () => save({ ...await seen() } as Record<string, number>, { lights: [light] }),
      // Code that knows nothing about the moves cannot lose them.
      "a new updatedAt": () => t.run((ctx) => ctx.db.patch(sceneId, { name: "Renamed", updatedAt: Date.now() + 60_000 })),
    };
    // A new mutation needs a case here.
    expect(Object.keys(changes)).toEqual(expect.arrayContaining(mutations));
    let x = 0;
    for (const [name, change] of Object.entries(changes)) {
      process.env.SPLIT_TOKEN_MOVES = "true";
      const { hero, secret } = await seen();
      await save({ hero, goblin: ++x, secret }, name === "update" ? {} : { lights: (await dm.query(api.scenes.getById, { id: sceneId }))!.lights });
      expect((await row()).moved).toContainEqual(expect.objectContaining({ id: "goblin", x }));
      process.env.SPLIT_TOKEN_MOVES = split;
      await change();
      expect(await seen(), `${name}, ${split}`).toMatchObject({ goblin: x });
    }
  }
});

test("while it is off, moves are written into the scene as before", async () => {
  delete process.env.SPLIT_TOKEN_MOVES;
  const { t, sceneId, player, stored, row, save, move } = await setup();
  const before = await stored();
  await move(1);
  expect(await stored()).toEqual({ ...before, tokens: before.tokens!.map((token) => token.id === "hero" ? { ...token, x: 1 } : token), updatedAt: expect.any(Number) });
  await save({ hero: 1, goblin: 2, secret: 3 });
  expect((await stored()).tokens!.map(({ x }) => x)).toEqual([1, 2, 3]);
  expect(await row()).toBeNull();
  expect(await player.query(api.players.getTokenMoves, { sceneId })).toBeNull();
  expect(await t.run((ctx) => ctx.db.system.query("_scheduled_functions").collect())).toEqual([]);
});

test("a DM's save that crosses a player's move does not undo it", async () => {
  const { seen, save, move, t } = await setup();
  for (const change of [{ lights: [light] }, { lights: [light] }]) {
    const { hero } = await seen();
    await move(hero + 1);
    // The second round is a save with only another token's position.
    await save({ hero, goblin: hero + 5, secret: 0 }, change);
    expect(await seen()).toMatchObject({ hero: hero + 1, goblin: hero + 5 });
  }
  // Later, the same spot is the DM putting the token back.
  await move(8);
  await t.run(async (ctx) => {
    const row = (await ctx.db.query("tokenMoves").first())!;
    await ctx.db.patch(row._id, { moved: row.moved.map((moved) => ({ ...moved, replaced: moved.replaced && { ...moved.replaced, at: Date.now() - 2000 } })) });
  });
  await save({ hero: 2, goblin: 0, secret: 0 }, { lights: [light] });
  expect(await seen()).toMatchObject({ hero: 2 });
});

test("the scheduled job stores the moves in the scene, and only its own", async () => {
  const { t, sceneId, stored, row, seen, save, move } = await setup();
  await move(1);
  const { startedAt: first } = await row();
  await save({ hero: 1, goblin: 0, secret: 0 }, { lights: [light] });
  await move(2);
  await t.mutation(internal.scenes.foldMoves, { sceneId, startedAt: first });
  expect((await stored()).tokens![0].x).toBe(1);
  const version = (await row()).updatedAt;
  await t.mutation(internal.scenes.foldMoves, { sceneId, startedAt: (await row()).startedAt });
  expect((await stored()).tokens![0].x).toBe(2);
  expect((await row()).moved).toEqual([]);
  expect((await stored()).updatedAt).toBe(version);
  await move(3);
  expect(await seen()).toMatchObject({ hero: 3 });
  const jobs = await t.run((ctx) => ctx.db.system.query("_scheduled_functions").collect());
  expect(jobs).toHaveLength(3);
});

test("players get no hidden token, and nobody else gets anything", async () => {
  const { t, sceneId, dm, player, row, save } = await setup();
  await save({ hero: 1, goblin: 2, secret: 3 });
  const ids = async (caller: typeof dm | typeof t) => (await caller.query(api.players.getTokenMoves, { sceneId }))?.moved.map(({ id }) => id);
  expect(await ids(dm)).toEqual(["hero", "goblin", "secret"]);
  expect(await ids(player)).toEqual(["hero", "goblin"]);
  expect(await ids(t)).toBeUndefined();
  expect(await ids(t.withIdentity({ subject: "stranger" }))).toBeUndefined();
  // Hiding a token also takes its earlier moves away.
  await save({ hero: 1, goblin: 2, secret: 3 }, { tokens: [{ id: "hero", templateId: "template", x: 1, y: 0, hidden: true }] });
  expect((await row()).moved).toEqual([]);
  await save({ hero: 1, goblin: 2, secret: 3 });
  await save({ hero: 4, goblin: 2, secret: 3 });
  await dm.mutation(api.players.removePlayer, { sceneId, creatorId: "dm", playerId: "p" });
  expect(await ids(player)).toBeUndefined();
});

test("switching off and going back to the older server loses no position", async () => {
  const { t, sceneId, stored, seen, save, move } = await setup();
  await save({ hero: 0, goblin: 5, secret: 0 });
  await move(1);
  process.env.SPLIT_TOKEN_MOVES = "false";
  await move(2);
  expect((await stored()).tokens!.map(({ x }) => x)).toEqual([2, 5, 0]);
  process.env.SPLIT_TOKEN_MOVES = "true";
  await move(3);
  // The older server only knows the scene; the position it stores wins over a move left behind.
  const tokens = (await stored()).tokens!.map((token) => ({ ...token, x: 9 }));
  await t.run((ctx) => ctx.db.patch(sceneId, { tokens, updatedAt: Date.now() }));
  expect(await seen()).toEqual({ hero: 9, goblin: 9, secret: 9 });
});

test("the page waits for the moves, and an older server still works", () => {
  // Isolate the convex/react mock from other suites.
  const result = spawnSync(process.execPath, ["--tsconfig-override", "tsconfig.app.json", resolve(import.meta.dir, "fixtures/sceneQuery.ts")], { encoding: "utf8" });
  expect(result.status, result.stderr).toBe(0);
  expect(result.stdout).toContain("Scene query verified");
});
