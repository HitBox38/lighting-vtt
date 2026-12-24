import { registerRateLimiter } from "./helpers/rateLimiter";
import { expect, test } from "bun:test";
import { convexTest } from "convex-test";
import schema from "../convex/schema";
import { api } from "../convex/_generated/api";

const modules = {
  "../convex/_generated/server.ts": () => import("../convex/_generated/server"),
  "../convex/players.ts": () => import("../convex/players"),
  "../convex/scenes.ts": () => import("../convex/scenes"),
};
const guestToken = "a".repeat(64);

async function setup() {
  const t = convexTest(schema, modules);
  await registerRateLimiter(t);
  const dm = t.withIdentity({ subject: "dm" });
  const member = t.withIdentity({ subject: "member" });
  const sceneId = await t.run((ctx) => ctx.db.insert("scenes", {
    creatorId: "dm", name: "Table", mapUrl: "map", lights: [], mirrors: [], presets: [],
    updatedAt: 1, dmLastSeen: Date.now(), inviteCode: "first-link",
  }));
  const join = { sceneId, inviteCode: "first-link", playerName: "Player", characterName: "Hero" };
  const guestId = await t.mutation(api.players.joinScene, { ...join, guestToken });
  const memberId = await member.mutation(api.players.joinScene, join);
  const snapshot = () => t.run(async (ctx) => ({
    scene: (await ctx.db.get(sceneId))!,
    sessions: await ctx.db.query("guestPlayerSessions").collect(),
    bookmarks: await ctx.db.query("playerSceneBookmarks").collect(),
  }));
  return { t, dm, member, sceneId, join, guestId, memberId, snapshot, owned: { sceneId, creatorId: "dm" } };
}

test("removing a player keeps the invite link unless a reset is requested", async () => {
  const { t, dm, member, join, guestId, memberId, snapshot, owned } = await setup();
  // Older clients omit the option entirely.
  await dm.mutation(api.players.removePlayer, { ...owned, playerId: guestId });
  await dm.mutation(api.players.removePlayer, { ...owned, playerId: memberId, resetInvite: false });
  expect((await snapshot()).scene).toMatchObject({ inviteCode: "first-link", players: [] });
  await t.mutation(api.players.joinScene, { ...join, guestToken });
  await member.mutation(api.players.joinScene, join);
  expect((await snapshot()).scene.players).toHaveLength(2);
});

test("removing a guest with a reset replaces the link and leaves other players seated", async () => {
  const { t, dm, member, sceneId, join, guestId, memberId, snapshot, owned } = await setup();
  await dm.mutation(api.players.removePlayer, { ...owned, playerId: guestId, resetInvite: true });
  const { scene, sessions } = await snapshot();
  expect(scene.inviteCode).toMatch(/^[A-Za-z2-9]{8}$/);
  expect(scene.players?.map((player) => player.id)).toEqual([memberId]);
  expect(sessions).toEqual([]);
  expect(await t.query(api.scenes.getById, { id: sceneId, playerId: guestId, guestToken })).toBeNull();
  expect(await t.query(api.players.getSceneByInviteCode, { inviteCode: "first-link" })).toBeNull();
  await expect(t.mutation(api.players.joinScene, { ...join, guestToken })).rejects.toThrow("Invalid scene invite");
  // The seated account still reconnects without the new link.
  expect(await member.mutation(api.players.joinScene, join)).toBe(memberId);
  // The new link works for whoever the DM shares it with.
  const inviteCode = scene.inviteCode!;
  expect((await t.query(api.players.getSceneByInviteCode, { inviteCode }))?._id).toBe(sceneId);
  await t.mutation(api.players.joinScene, { ...join, inviteCode, guestToken: "b".repeat(64) });
});

test("removing an account player with a reset requires the new link to join again", async () => {
  const { dm, member, sceneId, join, memberId, snapshot, owned } = await setup();
  await dm.mutation(api.players.removePlayer, { ...owned, playerId: memberId, resetInvite: true });
  const { scene, bookmarks } = await snapshot();
  // A saved bookmark alone grants neither access nor a seat.
  expect(bookmarks).toEqual([expect.objectContaining({ playerId: memberId })]);
  expect(await member.query(api.scenes.getById, { id: sceneId, playerId: memberId })).toBeNull();
  for (const inviteCode of [undefined, "first-link"]) {
    await expect(member.mutation(api.players.joinScene, { ...join, inviteCode })).rejects.toThrow("Invalid scene invite");
  }
  await member.mutation(api.players.joinScene, { ...join, inviteCode: scene.inviteCode });
});

test("a reset removal that finds no player changes nothing", async () => {
  const { dm, snapshot, owned } = await setup();
  const before = await snapshot();
  await expect(dm.mutation(api.players.removePlayer, { ...owned, playerId: "gone", resetInvite: true })).rejects.toThrow("already removed");
  expect(await snapshot()).toEqual(before);
});

test("turning invites off refuses new joins and keeps seated players", async () => {
  const { t, dm, member, sceneId, join, guestId, memberId, snapshot, owned } = await setup();
  const { inviteCode, ...before } = (await snapshot()).scene;
  expect(inviteCode).toBe("first-link");
  await dm.mutation(api.players.disableInvites, owned);
  await dm.mutation(api.players.disableInvites, owned);
  expect((await snapshot()).scene).toEqual(before);

  expect(await t.query(api.players.getSceneByInviteCode, { inviteCode: "first-link" })).toBeNull();
  for (const code of [undefined, "", "first-link"]) {
    const attempt = { ...join, inviteCode: code };
    await expect(t.mutation(api.players.joinScene, { ...attempt, guestToken: "b".repeat(64) })).rejects.toThrow("Invalid scene invite");
    await expect(t.withIdentity({ subject: "newcomer" }).mutation(api.players.joinScene, attempt)).rejects.toThrow("Invalid scene invite");
  }
  expect((await t.query(api.scenes.getById, { id: sceneId, playerId: guestId, guestToken }))?._id).toBe(sceneId);
  expect(await member.mutation(api.players.joinScene, { ...join, inviteCode: undefined })).toBe(memberId);

  // Removing someone must not turn invites back on.
  await dm.mutation(api.players.removePlayer, { ...owned, playerId: guestId, resetInvite: true });
  expect((await snapshot()).scene.inviteCode).toBeUndefined();

  // Creating a link again never revives the old one.
  const created = await dm.mutation(api.players.createInviteCode, owned);
  expect(created).not.toBe("first-link");
  await expect(t.mutation(api.players.joinScene, { ...join, guestToken })).rejects.toThrow("Invalid scene invite");
  await t.mutation(api.players.joinScene, { ...join, inviteCode: created, guestToken });
});

test("only the scene creator can reset or turn off invites", async () => {
  const { t, member, guestId, snapshot, owned } = await setup();
  const before = await snapshot();
  const refused = /Not authenticated|Unauthorized/;
  for (const [caller, creatorId] of [[t, "dm"], [member, "dm"], [member, "member"]] as const) {
    const args = { ...owned, creatorId };
    await expect(caller.mutation(api.players.disableInvites, args)).rejects.toThrow(refused);
    await expect(caller.mutation(api.players.removePlayer, { ...args, playerId: guestId, resetInvite: true })).rejects.toThrow(refused);
    await expect(caller.mutation(api.players.regenerateInviteCode, args)).rejects.toThrow(refused);
  }
  expect(await snapshot()).toEqual(before);
});
