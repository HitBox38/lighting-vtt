import { expect, test } from "bun:test";
import { convexTest } from "convex-test";
import schema from "../convex/schema";
import { api } from "../convex/_generated/api";
import { getBookmarkPresence, listPlayerBookmarks } from "../convex/players";

const modules = {
  "../convex/_generated/server.ts": () => import("../convex/_generated/server"),
  "../convex/players.ts": () => import("../convex/players"),
};

async function setup() {
  const t = convexTest(schema, modules);
  const owner = t.withIdentity({ subject: "bookmark-owner" });
  const other = t.withIdentity({ subject: "other-player" });
  const { bookmarkId, otherBookmarkId, sceneId } = await t.run(async (ctx) => {
    const sceneId = await ctx.db.insert("scenes", {
      creatorId: "gm", name: "Private campaign", mapUrl: "map", lights: [], mirrors: [],
      presets: [], updatedAt: 1, dmLastSeen: Date.now(),
    });
    const bookmark = {
      sceneId, playerId: "player", playerName: "Player", characterName: "Character", savedAt: 1,
    };
    const bookmarkId = await ctx.db.insert("playerSceneBookmarks", { ...bookmark, clerkUserId: "bookmark-owner" });
    const otherBookmarkId = await ctx.db.insert("playerSceneBookmarks", { ...bookmark, clerkUserId: "other-player", playerId: "other" });
    return { bookmarkId, otherBookmarkId, sceneId };
  });
  return { t, owner, other, bookmarkId, otherBookmarkId, sceneId };
}

test("anonymous and cross-account bookmark lists are rejected", async () => {
  const { t, other } = await setup();
  await expect(t.query(api.players.getPlayerBookmarks, { clerkUserId: "bookmark-owner" })).rejects.toThrow("Not authenticated");
  await expect(other.query(api.players.getPlayerBookmarks, { clerkUserId: "bookmark-owner" })).rejects.toThrow("Unauthorized");
});

test("the owner gets only their bookmarks and missing scenes remain omitted", async () => {
  const { t, owner, other, bookmarkId, otherBookmarkId, sceneId } = await setup();
  const ownRows = await owner.query(api.players.getPlayerBookmarks, { clerkUserId: "bookmark-owner" });
  expect(ownRows).toHaveLength(1);
  expect(ownRows[0]).toMatchObject({ _id: bookmarkId, sceneId, sceneName: "Private campaign", dmOnline: true });
  expect((await other.query(api.players.getPlayerBookmarks, { clerkUserId: "other-player" })).map((row) => row._id)).toEqual([otherBookmarkId]);
  expect(await t.withIdentity({ subject: "no-bookmarks" }).query(api.players.getPlayerBookmarks, { clerkUserId: "no-bookmarks" })).toEqual([]);
  await t.run((ctx) => ctx.db.delete(sceneId));
  expect(await owner.query(api.players.getPlayerBookmarks, { clerkUserId: "bookmark-owner" })).toEqual([]);
});

test("anonymous and cross-account deletion cannot change an existing bookmark", async () => {
  const { t, other, bookmarkId } = await setup();
  await expect(t.mutation(api.players.removeBookmark, { bookmarkId })).rejects.toThrow("Not authenticated");
  await expect(other.mutation(api.players.removeBookmark, { bookmarkId })).rejects.toThrow("Unauthorized");
  expect(await t.run((ctx) => ctx.db.get(bookmarkId))).not.toBeNull();
});

test("owner deletion is idempotent and leaves other accounts untouched", async () => {
  const { t, owner, bookmarkId, otherBookmarkId } = await setup();
  expect(await owner.mutation(api.players.removeBookmark, { bookmarkId })).toBeNull();
  expect(await owner.mutation(api.players.removeBookmark, { bookmarkId })).toBeNull();
  expect(await t.run((ctx) => ctx.db.get(bookmarkId))).toBeNull();
  expect(await t.run((ctx) => ctx.db.get(otherBookmarkId))).not.toBeNull();
  await expect(t.mutation(api.players.removeBookmark, { bookmarkId })).rejects.toThrow("Not authenticated");
});

test("the split bookmark and presence queries keep the same owner check and rows", async () => {
  const { t, owner, other, sceneId } = await setup();
  for (const query of [api.players.listPlayerBookmarks, api.players.getBookmarkPresence]) {
    await expect(t.query(query, { clerkUserId: "bookmark-owner" })).rejects.toThrow("Not authenticated");
    await expect(other.query(query, { clerkUserId: "bookmark-owner" })).rejects.toThrow("Unauthorized");
  }
  const mine = { clerkUserId: "bookmark-owner" };
  const combined = await owner.query(api.players.getPlayerBookmarks, mine);
  expect(await owner.query(api.players.listPlayerBookmarks, mine)).toEqual(combined.map((row) => Object.fromEntries(Object.entries(row).filter(([key]) => key !== "dmOnline"))));
  expect(await owner.query(api.players.getBookmarkPresence, mine)).toEqual([]);
  const presenceId = await t.run(async (ctx) => {
    await ctx.db.insert("scenePlayerAccounts", { sceneId, clerkUserId: "bookmark-owner" });
    return await ctx.db.insert("dmPresence", { sceneId, creatorId: "gm", lastSeen: 5 });
  });
  expect(await owner.query(api.players.getBookmarkPresence, mine)).toEqual([{ sceneId, lastSeen: 5, onlineForMs: 0 }]);
  const lastSeen = Date.now() - 15_000;
  await t.run((ctx) => ctx.db.patch(presenceId, { lastSeen }));
  const [recent] = await owner.query(api.players.getBookmarkPresence, mine);
  expect(recent.onlineForMs).toBeGreaterThan(20_000);
  expect(recent.onlineForMs).toBeLessThanOrEqual(30_000);
  await t.run((ctx) => ctx.db.delete(sceneId));
  expect(await owner.query(api.players.listPlayerBookmarks, mine)).toEqual([]);
});

test("a heartbeat makes presence reread, but no scene", async () => {
  const { t, sceneId } = await setup();
  await t.run((ctx) => ctx.db.insert("dmPresence", { sceneId, creatorId: "gm", lastSeen: 5 }));
  /** Tables one query reads. Convex reruns a query when a row it read changes. */
  const tablesRead = (query: unknown) => t.run(async (ctx) => {
    const tables = new Set<string>();
    const db = {
      query: (table: Parameters<typeof ctx.db.query>[0]) => { tables.add(table); return ctx.db.query(table); },
      get: (id: typeof sceneId) => { tables.add("scenes"); return ctx.db.get(id); },
    };
    const auth = { getUserIdentity: async () => ({ subject: "bookmark-owner" }) };
    await (query as { _handler: (ctx: unknown, args: unknown) => Promise<unknown> })._handler({ db, auth }, { clerkUserId: "bookmark-owner" });
    return [...tables].sort();
  });
  // Not a player any more: heartbeats do not even rerun the query.
  expect(await tablesRead(getBookmarkPresence)).toEqual(["playerSceneBookmarks", "scenePlayerAccounts"]);
  await t.run((ctx) => ctx.db.insert("scenePlayerAccounts", { sceneId, clerkUserId: "bookmark-owner" }));
  expect(await tablesRead(getBookmarkPresence)).toEqual(["dmPresence", "playerSceneBookmarks", "scenePlayerAccounts"]);
  expect(await tablesRead(listPlayerBookmarks)).toEqual(["playerSceneBookmarks", "scenes"]);
});
