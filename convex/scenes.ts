import { canReadScene } from "./lib/sceneAuth";
import { ConvexError, v } from "convex/values";
import { internal } from "./_generated/api";
import { internalMutation, query, mutation } from "./_generated/server";
import { repairTokenPositions, withTokenMoves } from "../shared/index";
import {
  effectInstanceValidator,
  lightValidator,
  mirrorValidator,
  presetValidator,
  sceneDocValidator,
  tokenTemplateValidator,
  tokenInstanceValidator,
} from "./schema";
import { creatorSceneValidator, playerSceneValidator, toPlayerScene } from "./lib/sceneAuth";
import { assertCreatorMatchesIdentity, getCurrentUserId, getCurrentUserIdOrNull } from "./lib/auth";
import { assertSceneEffectInstances } from "./lib/effectInstances";
import { insertScene, listSceneSummaries, nextMark, patchScene, saveSceneSummary, setMark } from "./lib/sceneSummaries";
import { itemEditValidator, mergeScene } from "./lib/sceneEdits";
import { assertSceneSize, limitSceneActivity, limitSceneWrite, MAX_MAP_URL_LENGTH, MAX_SCENE_NAME_LENGTH } from "./lib/spamProtection";
import { findTokenMoves, keepUnseenMoves, nextUpdatedAt, onlyPositionsDiffer, saveTokenMoves, splitTokenMoves } from "./lib/tokenMoves";

// ---------------------------------------------------------------------------
// Queries
// ---------------------------------------------------------------------------

const sceneSummaryValidator = v.object({
  ...sceneDocValidator.pick("_id", "_creationTime", "name", "mapUrl", "thumbnailUrl", "updatedAt").fields,
  lightCount: v.number(),
  presetCount: v.number(),
});

/** Fetch every full scene belonging to a given creator. Kept for tabs opened before getSummariesByCreatorId existed. */
export const getByCreatorId = query({
  args: { creatorId: v.string() },
  returns: v.array(sceneDocValidator),
  handler: async (ctx, args) => {
    await assertCreatorMatchesIdentity(ctx, args.creatorId);
    return await ctx.db
      .query("scenes")
      .withIndex("by_creatorId", (q) => q.eq("creatorId", args.creatorId))
      .collect();
  },
});

/** Fetch what scene lists show for a given creator. */
export const getSummariesByCreatorId = query({
  args: { creatorId: v.string() },
  returns: v.array(sceneSummaryValidator),
  handler: async (ctx, args) => {
    await assertCreatorMatchesIdentity(ctx, args.creatorId);
    const summaries = await listSceneSummaries(ctx, args.creatorId);
    return summaries.map(({ sceneId, sceneCreationTime, name, mapUrl, thumbnailUrl, updatedAt, lightCount, presetCount }) => ({
      _id: sceneId, _creationTime: sceneCreationTime, name, mapUrl, thumbnailUrl, updatedAt, lightCount, presetCount,
    }));
  },
});

/** Fetch the full scene for its creator, or the player view for a current authenticated player. */
export const getById = query({
  args: {
    id: v.id("scenes"),
    playerId: v.optional(v.string()),
    guestToken: v.optional(v.string()),
    /** False when the caller also reads `players.getTokenMoves`, so a move does not send the scene again. */
    positions: v.optional(v.literal(false)),
    /** False when the caller reads `getPresets` once instead, so a change does not send every preset again. */
    presets: v.optional(v.literal(false)),
  },
  returns: v.union(creatorSceneValidator, playerSceneValidator, v.null()),
  handler: async (ctx, args) => {
    const stored = await ctx.db.get(args.id);
    if (!stored || !await canReadScene(ctx, stored, args)) return null;
    const scene = args.positions === false ? stored : withTokenMoves(stored, await findTokenMoves(ctx, args.id));
    return scene.creatorId === await getCurrentUserIdOrNull(ctx)
      ? { ...scene, ...(args.presets === false ? { presets: [] } : {}), isCreator: true as const }
      : toPlayerScene(scene);
  },
});

/** The creator's presets; empty for everyone else. */
export const getPresets = query({
  args: { id: v.id("scenes") },
  returns: v.array(presetValidator),
  handler: async (ctx, args) => {
    const scene = await ctx.db.get(args.id);
    return scene && scene.creatorId === await getCurrentUserIdOrNull(ctx) ? scene.presets : [];
  },
});

// ---------------------------------------------------------------------------
// Mutations
// ---------------------------------------------------------------------------

/** Create a brand-new scene with empty lights / mirrors / presets. */
export const create = mutation({
  args: {
    creatorId: v.string(),
    name: v.string(),
    mapUrl: v.string(),
  },
  returns: v.id("scenes"),
  handler: async (ctx, args) => {
    await assertCreatorMatchesIdentity(ctx, args.creatorId);
    if (args.name.length > MAX_SCENE_NAME_LENGTH) {
      throw new ConvexError(`Scene names must be at most ${MAX_SCENE_NAME_LENGTH} characters.`);
    }
    if (args.mapUrl.length > MAX_MAP_URL_LENGTH) {
      throw new ConvexError("The map image address is too long.");
    }
    await limitSceneWrite(ctx, "createScene", args.creatorId);
    return await insertScene(ctx, {
      creatorId: args.creatorId,
      name: args.name,
      mapUrl: args.mapUrl,
      lights: [],
      mirrors: [],
      effects: [],
      presets: [],
      tokenTemplates: [],
      tokens: [],
      updatedAt: Date.now(),
    });
  },
});

/**
 * Store the library picture of a scene that has none. Returns false when it already has one,
 * so the caller can delete its duplicate. `updatedAt` stays: the scene itself did not change.
 */
export const setThumbnail = mutation({
  args: { id: v.id("scenes"), thumbnailUrl: v.string() },
  returns: v.boolean(),
  handler: async (ctx, args) => {
    const userId = await getCurrentUserId(ctx);
    const scene = await ctx.db.get(args.id);
    if (!scene) {
      throw new Error("Scene not found");
    }
    if (scene.creatorId !== userId) {
      throw new Error("Unauthorized: only the scene creator can update this scene");
    }
    if (args.thumbnailUrl.length > MAX_MAP_URL_LENGTH) {
      throw new ConvexError("The map image address is too long.");
    }
    if (scene.thumbnailUrl) return false;
    await limitSceneActivity(ctx, "sceneEdit", userId);
    await patchScene(ctx, scene, { thumbnailUrl: args.thumbnailUrl });
    return true;
  },
});

/**
 * Save the lights, mirrors, effects and tokens of an existing scene.
 * With `edits`, only those are saved, so a tab with an older copy does not undo what another one saved.
 * While `SPLIT_TOKEN_MOVES` is on and only token positions changed, only those are saved.
 * Only the scene's creator is allowed to perform this operation.
 * Returns true when the scene also has changes from elsewhere that this tab does not show yet.
 */
export const update = mutation({
  args: {
    id: v.id("scenes"),
    creatorId: v.string(),
    lights: v.array(lightValidator),
    mirrors: v.array(mirrorValidator),
    effects: v.optional(v.array(effectInstanceValidator)),
    tokenTemplates: v.array(tokenTemplateValidator),
    tokens: v.array(tokenInstanceValidator),
    /** Missing from tabs opened before this existed, and for a new scene: then everything is saved as sent. */
    edits: v.optional(v.array(itemEditValidator)),
  },
  returns: v.boolean(),
  handler: async (ctx, { edits, ...sent }) => {
    await assertCreatorMatchesIdentity(ctx, sent.creatorId);
    const scene = await ctx.db.get(sent.id);
    if (!scene) {
      throw new Error("Scene not found");
    }
    if (scene.creatorId !== sent.creatorId) {
      throw new Error("Unauthorized: only the scene creator can update this scene");
    }
    await limitSceneActivity(ctx, "sceneEdit", sent.creatorId);

    const row = await findTokenMoves(ctx, sent.id);
    const { unseen, ...args } = edits ? mergeScene(withTokenMoves(scene, row), sent, edits) : { unseen: false, ...sent };
    // Repair rather than refuse, so one bad token cannot block a DM's whole save.
    const tokens = keepUnseenMoves(repairTokenPositions(args.tokens), row);
    if (splitTokenMoves() && onlyPositionsDiffer(scene, { ...args, tokens })) {
      const current = withTokenMoves(scene, row).tokens ?? [];
      const moved = tokens.some(({ x, y }, index) => x !== current[index].x || y !== current[index].y);
      if (moved) await saveTokenMoves(ctx, scene, row, tokens);
      return unseen;
    }

    const effects = await assertSceneEffectInstances(ctx, scene, args.effects ?? [], "a scene");
    const change = {
      lights: args.lights,
      mirrors: args.mirrors,
      effects,
      tokenTemplates: args.tokenTemplates,
      tokens,
      updatedAt: nextUpdatedAt(scene, row),
    };
    assertSceneSize(scene, change);
    await patchScene(ctx, scene, change);
    // The scene has them now, and a token hidden just now must not stay readable there.
    if (row?.moved.length) await ctx.db.patch(row._id, { moved: [] });

    return unseen;
  },
});

/**
 * Create or update a preset within a scene's presets array.
 * If a preset with the same `id` already exists it is replaced; otherwise the
 * new preset is appended.
 */
export const savePreset = mutation({
  args: {
    id: v.id("scenes"),
    creatorId: v.string(),
    preset: presetValidator,
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    await assertCreatorMatchesIdentity(ctx, args.creatorId);
    const scene = await ctx.db.get(args.id);
    if (!scene) {
      throw new Error("Scene not found");
    }
    if (scene.creatorId !== args.creatorId) {
      throw new Error("Unauthorized: only the scene creator can modify presets");
    }
    await limitSceneActivity(ctx, "sceneEdit", args.creatorId);

    const preset = {
      ...args.preset,
      effects: await assertSceneEffectInstances(ctx, scene, args.preset.effects ?? [], "a preset"),
    };
    const existingIndex = scene.presets.findIndex((p) => p.id === preset.id);
    const updatedPresets = [...scene.presets];

    if (existingIndex >= 0) {
      updatedPresets[existingIndex] = preset;
    } else {
      updatedPresets.push(preset);
    }
    assertSceneSize(scene, { presets: updatedPresets });

    await patchScene(ctx, scene, {
      presets: updatedPresets,
      updatedAt: Date.now(),
    });

    return null;
  },
});

/** Remove a preset by its client-generated id from a scene's presets array. */
export const deletePreset = mutation({
  args: {
    id: v.id("scenes"),
    creatorId: v.string(),
    presetId: v.string(),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    await assertCreatorMatchesIdentity(ctx, args.creatorId);
    const scene = await ctx.db.get(args.id);
    if (!scene) {
      throw new Error("Scene not found");
    }
    if (scene.creatorId !== args.creatorId) {
      throw new Error("Unauthorized: only the scene creator can modify presets");
    }
    await limitSceneActivity(ctx, "sceneEdit", args.creatorId);

    const updatedPresets = scene.presets.filter((p) => p.id !== args.presetId);
    // Already gone, for example deleted in another tab.
    if (updatedPresets.length === scene.presets.length) {
      return null;
    }

    await patchScene(ctx, scene, {
      presets: updatedPresets,
      updatedAt: Date.now(),
    });

    return null;
  },
});

/**
 * Gives every existing scene a summary, a few at a time, and then its creator's library starts using them. Run it once
 * with `{}` after deploying summaries. It continues by itself; if it stops halfway, or to repair summaries, run it again.
 */
export const backfillSummaries = internalMutation({
  args: { next: v.optional(v.object({ cursor: v.string(), creatorId: v.string(), upTo: v.number() })) },
  returns: v.null(),
  handler: async (ctx, { next }) => {
    // From the start of the whole run: scenes saved while it runs are above the mark.
    const upTo = next?.upTo ?? nextMark();
    let creatorId = next?.creatorId;
    // Few, because reading more large scenes at once can take longer than the second that Convex allows.
    const { page, isDone, continueCursor } = await ctx.db.query("scenes").withIndex("by_creatorId")
      .paginate({ numItems: 4, cursor: next?.cursor ?? null });
    for (const scene of page) {
      // Scenes come one creator after the other.
      if (creatorId !== undefined && creatorId !== scene.creatorId) await setMark(ctx, creatorId, upTo);
      creatorId = scene.creatorId;
      await saveSceneSummary(ctx, scene);
    }
    if (creatorId === undefined) return null;
    if (isDone) {
      await setMark(ctx, creatorId, upTo);
      console.log("Every scene has a summary.");
    } else {
      await ctx.scheduler.runAfter(0, internal.scenes.backfillSummaries, { next: { cursor: continueCursor, creatorId, upTo } });
    }
    return null;
  },
});

/** Writes the token moves into the scene, so it is never more than a few minutes behind. */
export const foldMoves = internalMutation({
  args: { sceneId: v.id("scenes"), startedAt: v.number() },
  returns: v.null(),
  handler: async (ctx, args) => {
    const row = await findTokenMoves(ctx, args.sceneId);
    // Another write has already done it; moves made since then have their own job.
    if (row?.startedAt !== args.startedAt || row.moved.length === 0) return null;
    const scene = await ctx.db.get(args.sceneId);
    if (!scene) return null;
    const { tokens, updatedAt } = withTokenMoves(scene, row);
    await patchScene(ctx, scene, { tokens, updatedAt });
    await ctx.db.patch(row._id, { moved: [] });
    return null;
  },
});
