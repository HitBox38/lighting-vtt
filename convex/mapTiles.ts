import { ConvexError, v } from "convex/values";
import { mapTileGrid, MAX_TILE_SET_BYTES } from "../shared/mapTiles";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { internalMutation, internalQuery, mutation, query, type MutationCtx } from "./_generated/server";
import { getCurrentUserId, getCurrentUserIdOrNull } from "./lib/auth";
import { canReadScene } from "./lib/sceneAuth";
import { RESERVATION_MS, reserveStorage, settleStorage } from "./uploads";

/** Lets files that are on their way arrive before their set is deleted. */
const STRAGGLER_MS = 60_000;

/** Off: no scene has tiles, and none are made. Finished sets stay stored and work again when it is switched back on. */
const mapTilesEnabled = () => process.env.MAP_TILES === "true";

const findSet = async (ctx: MutationCtx, sceneId: Id<"scenes">, status: Doc<"mapTiles">["status"]) =>
  (await ctx.db.query("mapTiles").withIndex("by_sceneId", (q) => q.eq("sceneId", sceneId)).collect())
    .find((set) => set.status === status);

async function discardSet(ctx: MutationCtx, setId: Id<"mapTiles">) {
  await ctx.db.patch(setId, { status: "discarded" });
  await ctx.scheduler.runAfter(STRAGGLER_MS, internal.uploadthingActions.deleteMapTiles, { setId });
}

/**
 * The tiles of a scene's map, for anyone who may read the scene. "missing" tells the creator's page
 * that it may make them; everyone else gets null and loads the original map.
 */
export const get = query({
  args: { sceneId: v.id("scenes"), playerId: v.optional(v.string()), guestToken: v.optional(v.string()) },
  returns: v.union(
    v.null(),
    v.literal("missing"),
    v.object({ width: v.number(), height: v.number(), baseUrl: v.string(), keys: v.array(v.string()) }),
  ),
  handler: async (ctx, args) => {
    if (!mapTilesEnabled()) return null;
    const scene = await ctx.db.get(args.sceneId);
    if (!scene || !await canReadScene(ctx, scene, args)) return null;
    const sets = await ctx.db.query("mapTiles").withIndex("by_sceneId", (q) => q.eq("sceneId", args.sceneId)).collect();
    const ready = sets.find((set) => set.status === "ready");
    if (ready?.baseUrl && ready.keys) {
      return { width: ready.width, height: ready.height, baseUrl: ready.baseUrl, keys: ready.keys };
    }
    return sets.every(({ status }) => status === "discarded") && scene.creatorId === await getCurrentUserIdOrNull(ctx) ? "missing" : null;
  },
});

/** Opens a tile set before any upload URL is issued. Returns why not when it may not be uploaded. */
export const begin = internalMutation({
  args: { ownerId: v.string(), sceneId: v.string(), width: v.number(), height: v.number(), fileCount: v.number(), bytes: v.number() },
  returns: v.object({ setId: v.optional(v.id("mapTiles")), refused: v.optional(v.string()) }),
  handler: async (ctx, args) => {
    const sceneId = ctx.db.normalizeId("scenes", args.sceneId);
    const scene = sceneId && await ctx.db.get(sceneId);
    if (!mapTilesEnabled() || !scene || scene.creatorId !== args.ownerId) return { refused: "This scene cannot get map tiles" };
    if (mapTileGrid(args.width, args.height)?.fileCount !== args.fileCount || args.bytes > MAX_TILE_SET_BYTES) {
      return { refused: "These are not the tiles of a map" };
    }
    // A discarded set only waits for its files to be deleted.
    if (await findSet(ctx, scene._id, "uploading") || await findSet(ctx, scene._id, "ready")) {
      return { refused: "This map already has tiles, or another tab is making them" };
    }
    const reservationId = await reserveStorage(ctx, args.ownerId, args.bytes);
    if (reservationId === null) return { refused: "Your image storage is full" };
    const setId = await ctx.db.insert("mapTiles", {
      sceneId: scene._id, ownerId: args.ownerId, width: args.width, height: args.height, status: "uploading", reservationId,
    });
    // Also cleans up after a tab that was closed. The upload URLs have expired by then.
    await ctx.scheduler.runAfter(RESERVATION_MS, internal.mapTiles.expire, { setId });
    return { setId };
  },
});

/** Called only after the UploadThing SDK verifies the provider's callback. */
export const recordFile = internalMutation({
  args: { setId: v.id("mapTiles"), index: v.number(), key: v.string(), url: v.string(), size: v.number() },
  returns: v.null(),
  handler: async (ctx, args) => {
    const set = await ctx.db.get(args.setId);
    const existing = await ctx.db.query("mapTileFiles")
      .withIndex("by_setId_and_index", (q) => q.eq("setId", args.setId).eq("index", args.index)).first();
    // The provider may call more than once.
    if (existing?.key === args.key || set?.keys?.includes(args.key)) return null;
    // Nothing would ever delete a file that arrives after its set was finished or deleted.
    if (!set || set.status === "ready" || existing) {
      await ctx.scheduler.runAfter(0, internal.uploadthingActions.deleteMapTileFile, { key: args.key });
      return null;
    }
    await ctx.db.insert("mapTileFiles", args);
    return null;
  },
});

/** Shows the tiles to everyone, once every file has arrived. Returns false, and discards them, when one is missing. */
export const finish = mutation({
  args: { sceneId: v.id("scenes") },
  returns: v.boolean(),
  handler: async (ctx, args) => {
    const userId = await getCurrentUserId(ctx);
    const set = await findSet(ctx, args.sceneId, "uploading");
    if (!set || set.ownerId !== userId) throw new ConvexError("This scene has no map tiles to finish");
    const files = await ctx.db.query("mapTileFiles").withIndex("by_setId_and_index", (q) => q.eq("setId", set._id)).collect();
    const baseUrl = files[0]?.url.slice(0, -files[0].key.length);
    const complete = files.length === mapTileGrid(set.width, set.height)?.fileCount
      && files.every((file, index) => file.index === index && file.url === baseUrl + file.key);
    if (!complete) {
      await discardSet(ctx, set._id);
      return false;
    }
    await settleStorage(ctx, set.ownerId, set.reservationId, files.reduce((sum, { size }) => sum + size, 0));
    await ctx.db.patch(set._id, { status: "ready", baseUrl, keys: files.map(({ key }) => key) });
    for (const file of files) await ctx.db.delete(file._id);
    return true;
  },
});

/** The creator's upload failed: delete what arrived, so a later visit can try again. */
export const discard = mutation({
  args: { sceneId: v.id("scenes") },
  returns: v.null(),
  handler: async (ctx, args) => {
    const userId = await getCurrentUserId(ctx);
    const set = await findSet(ctx, args.sceneId, "uploading");
    if (set?.ownerId === userId) await discardSet(ctx, set._id);
    return null;
  },
});

/** Discards a set that never finished. */
export const expire = internalMutation({
  args: { setId: v.id("mapTiles") },
  returns: v.null(),
  handler: async (ctx, { setId }) => {
    if ((await ctx.db.get(setId))?.status === "uploading") await discardSet(ctx, setId);
    return null;
  },
});

export const listDiscarded = internalQuery({
  args: { setId: v.id("mapTiles") },
  returns: v.array(v.string()),
  handler: async (ctx, { setId }) => {
    if ((await ctx.db.get(setId))?.status !== "discarded") return [];
    const files = await ctx.db.query("mapTileFiles").withIndex("by_setId_and_index", (q) => q.eq("setId", setId)).collect();
    return files.map(({ key }) => key);
  },
});

/** Called only after the provider confirmed the deletion of `keys`. */
export const forget = internalMutation({
  args: { setId: v.id("mapTiles"), keys: v.array(v.string()) },
  returns: v.null(),
  handler: async (ctx, args) => {
    const set = await ctx.db.get(args.setId);
    if (set?.status !== "discarded") return null;
    const deleted = new Set(args.keys);
    const files = await ctx.db.query("mapTileFiles").withIndex("by_setId_and_index", (q) => q.eq("setId", set._id)).collect();
    for (const file of files) if (deleted.has(file.key)) await ctx.db.delete(file._id);
    if (files.some(({ key }) => !deleted.has(key))) {
      // One more arrived meanwhile.
      await ctx.scheduler.runAfter(STRAGGLER_MS, internal.uploadthingActions.deleteMapTiles, { setId: set._id });
      return null;
    }
    await settleStorage(ctx, set.ownerId, set.reservationId, 0);
    await ctx.db.delete(set._id);
    return null;
  },
});
