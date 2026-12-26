import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { convexTest } from "convex-test";
import { api } from "../convex/_generated/api";
import { getDmLastSeen } from "../convex/players";
import schema from "../convex/schema";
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

async function setup(dmLastSeen?: number) {
  const t = convexTest(schema, modules);
  await registerRateLimiter(t);
  const sceneId = await t.run((ctx) => ctx.db.insert("scenes", {
    creatorId: "dm", name: "Table", mapUrl: "map", lights: [], mirrors: [], presets: [], updatedAt: 1, inviteCode: "invite",
    ...(dmLastSeen === undefined ? {} : { dmLastSeen }),
  }));
  const beat = { sceneId, creatorId: "dm" };
  const join = { sceneId, inviteCode: "invite", playerName: "Player", characterName: "Hero" };
  return { t, sceneId, beat, join, dm: t.withIdentity({ subject: "dm" }) };
}

test("heartbeats keep one presence row and leave the scene document unchanged", async () => {
  const { t, sceneId, beat, dm } = await setup();
  const before = await t.run((ctx) => ctx.db.get(sceneId));
  await Promise.all([dm.mutation(api.players.dmHeartbeat, beat), dm.mutation(api.players.dmHeartbeat, beat)]);
  now += 20_000;
  await dm.mutation(api.players.dmHeartbeat, beat);
  expect(await t.run((ctx) => ctx.db.get(sceneId))).toEqual(before);
  const rows = await t.run((ctx) => ctx.db.query("dmPresence").collect());
  expect(rows).toHaveLength(1);
  expect(rows[0]).toMatchObject({ sceneId, creatorId: "dm", lastSeen: now });
});

test("only the scene's creator can report presence, before and after the first heartbeat", async () => {
  const { t, beat, dm } = await setup();
  const other = t.withIdentity({ subject: "other" });
  const attempts = async () => {
    await expect(t.mutation(api.players.dmHeartbeat, beat)).rejects.toThrow("Not authenticated");
    await expect(other.mutation(api.players.dmHeartbeat, beat)).rejects.toThrow("does not match");
    await expect(other.mutation(api.players.dmHeartbeat, { ...beat, creatorId: "other" })).rejects.toThrow("Unauthorized");
  };
  await attempts();
  await dm.mutation(api.players.dmHeartbeat, beat);
  await attempts();
});

test("heartbeats from ten open tabs pass, and a flood is limited until it refills", async () => {
  const { beat, dm } = await setup();
  for (let i = 0; i < 30; i++) {
    for (let tab = 0; tab < 10; tab++) await dm.mutation(api.players.dmHeartbeat, beat);
    now += 20_000;
  }
  for (let i = 0; i < 60; i++) await dm.mutation(api.players.dmHeartbeat, beat);
  await expect(dm.mutation(api.players.dmHeartbeat, beat)).rejects.toThrow("RateLimited");
  now += 20_000;
  await dm.mutation(api.players.dmHeartbeat, beat);
});

test("presence is readable by the creator and current players only", async () => {
  const { t, sceneId, beat, join, dm } = await setup();
  await dm.mutation(api.players.dmHeartbeat, beat);
  const guestToken = "a".repeat(64);
  const member = t.withIdentity({ subject: "member" });
  const guestId = await t.mutation(api.players.joinScene, { ...join, guestToken });
  const memberId = await member.mutation(api.players.joinScene, join);

  expect(await dm.query(api.players.getDmLastSeen, { sceneId })).toBe(now);
  expect(await member.query(api.players.getDmLastSeen, { sceneId, playerId: memberId })).toBe(now);
  expect(await t.query(api.players.getDmLastSeen, { sceneId, playerId: guestId, guestToken })).toBe(now);

  const outsider = t.withIdentity({ subject: "outsider" });
  for (const caller of [t, outsider]) {
    for (const proof of [{}, { playerId: memberId }, { playerId: guestId }, { playerId: guestId, guestToken: "b".repeat(64) }, { playerId: memberId, guestToken }]) {
      expect(await caller.query(api.players.getDmLastSeen, { sceneId, ...proof })).toBeNull();
    }
  }

  for (const playerId of [guestId, memberId]) await dm.mutation(api.players.removePlayer, { ...beat, playerId });
  expect(await t.query(api.players.getDmLastSeen, { sceneId, playerId: guestId, guestToken })).toBeNull();
});

test("heartbeats reach the creator and players without reading the scene", async () => {
  const { t, sceneId, beat, join, dm } = await setup(Date.now());
  const guestToken = "a".repeat(64);
  // One account joined before memberships were recorded, one before the first heartbeat, one after it.
  await t.run((ctx) => ctx.db.patch(sceneId, {
    players: [{ id: "old", playerName: "Old", characterName: "Hero", clerkUserId: "old", tokenInstanceIds: [] }],
  }));
  const early = t.withIdentity({ subject: "early" });
  const late = t.withIdentity({ subject: "late" });
  await early.mutation(api.players.joinScene, join);
  await dm.mutation(api.players.dmHeartbeat, beat);
  await late.mutation(api.players.joinScene, join);
  await late.mutation(api.players.joinScene, join);
  const guestId = await t.mutation(api.players.joinScene, { ...join, guestToken });
  expect((await t.run((ctx) => ctx.db.query("scenePlayerAccounts").collect())).map((row) => row.clerkUserId).sort()).toEqual(["early", "late", "old"]);

  /** Runs the real handler and counts how often it loads the scene document. */
  const lastSeen = (subject: string | null, proof: object = {}) => t.run(async (ctx) => {
    let sceneReads = 0;
    const db = new Proxy(ctx.db, { get: (target, name) => {
      const value: unknown = Reflect.get(target, name);
      if (typeof value !== "function") return value;
      return (...args: unknown[]) => {
        if (args.includes(sceneId) || (name === "query" && args[0] === "scenes")) sceneReads++;
        return value.apply(target, args);
      };
    } });
    const { _handler } = getDmLastSeen as unknown as { _handler: (ctx: object, args: object) => Promise<number | null> };
    const result = await _handler({ db, auth: { getUserIdentity: async () => subject && { subject } } }, { sceneId, ...proof });
    return { result, sceneReads };
  });
  // convex-test can run a transaction up to 1 ms ahead of the frozen clock.
  const heartbeat = { result: expect.closeTo(now, -1), sceneReads: 0 };
  for (const subject of ["dm", "early", "late", "old"]) expect(await lastSeen(subject), subject).toEqual(heartbeat);
  expect(await lastSeen(null, { playerId: guestId, guestToken })).toEqual(heartbeat);
  expect(await lastSeen("outsider")).toEqual({ result: null, sceneReads: 1 });
});

test("a removed account loses presence at once and regains it by joining again", async () => {
  const { t, sceneId, beat, join, dm } = await setup();
  await dm.mutation(api.players.dmHeartbeat, beat);
  const member = t.withIdentity({ subject: "member" });
  const other = t.withIdentity({ subject: "other" });
  await other.mutation(api.players.joinScene, join);
  const library = () => member.query(api.players.getBookmarkPresence, { clerkUserId: "member" });
  for (let i = 0; i < 2; i++) {
    const playerId = await member.mutation(api.players.joinScene, join);
    // convex-test can run a transaction up to 1 ms ahead of the frozen clock.
    expect(await library()).toEqual([{ sceneId, lastSeen: now, onlineForMs: expect.closeTo(45_000, -1) }]);
    expect(await member.query(api.players.getDmLastSeen, { sceneId, playerId })).toBe(now);
    await dm.mutation(api.players.removePlayer, { ...beat, playerId });
    expect(await member.query(api.players.getDmLastSeen, { sceneId, playerId })).toBeNull();
    // The bookmark stays for rejoining, but gives no access.
    expect(await library()).toEqual([]);
    expect(await member.query(api.players.getPlayerBookmarks, { clerkUserId: "member" })).toHaveLength(1);
    expect(await other.query(api.players.getDmLastSeen, { sceneId })).toBe(now);
  }
});

test("scenes without a presence row use the stored time, and a newer row wins", async () => {
  const stored = Date.now() - 10_000;
  const { t, sceneId, beat, join, dm } = await setup(stored);
  const member = t.withIdentity({ subject: "member" });
  const online = async () => [
    (await member.query(api.players.getSceneByInviteCode, { inviteCode: "invite" }))!.dmOnline,
    (await member.query(api.players.getPlayerBookmarks, { clerkUserId: "member" }))[0].dmOnline,
  ];
  await member.mutation(api.players.joinScene, join);
  expect(await member.query(api.players.getDmLastSeen, { sceneId })).toBe(stored);
  expect(await t.query(api.players.getDmLastSeen, { sceneId })).toBeNull();
  expect(await online()).toEqual([true, true]);

  now += 60_000;
  expect(await online()).toEqual([false, false]);
  await expect(t.withIdentity({ subject: "late" }).mutation(api.players.joinScene, join)).rejects.toThrow("not currently online");

  await dm.mutation(api.players.dmHeartbeat, beat);
  expect(await online()).toEqual([true, true]);
  expect(await member.query(api.players.getDmLastSeen, { sceneId })).toBe(now);
  await t.withIdentity({ subject: "late" }).mutation(api.players.joinScene, join);
});

test("a scene nobody opened yet reports no presence", async () => {
  const { sceneId, dm } = await setup();
  expect(await dm.query(api.players.getDmLastSeen, { sceneId })).toBeNull();
});
