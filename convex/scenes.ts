import { canReadScene } from "./lib/sceneAuth";
import { ConvexError, v } from "convex/values";
import { query, mutation } from "./_generated/server";
import { repairTokenPositions } from "../shared/index";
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
import { assertSceneSize, limitSceneActivity, limitSceneWrite, MAX_MAP_URL_LENGTH, MAX_SCENE_NAME_LENGTH } from "./lib/spamProtection";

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

/** Fetch what scene lists show for a given creator. Still reads every full scene; only the response is small. */
export const getSummariesByCreatorId = query({
  args: { creatorId: v.string() },
  returns: v.array(sceneSummaryValidator),
  handler: async (ctx, args) => {
    await assertCreatorMatchesIdentity(ctx, args.creatorId);
    const scenes = await ctx.db
      .query("scenes")
      .withIndex("by_creatorId", (q) => q.eq("creatorId", args.creatorId))
      .collect();
    return scenes.map(({ _id, _creationTime, name, mapUrl, thumbnailUrl, updatedAt, lights, presets }) => ({
      _id, _creationTime, name, mapUrl, thumbnailUrl, updatedAt, lightCount: lights.length, presetCount: presets.length,
    }));
  },
});

/** Fetch the full scene for its creator, or the player view for a current authenticated player. */
export const getById = query({
  args: { id: v.id("scenes"), playerId: v.optional(v.string()), guestToken: v.optional(v.string()) },
  returns: v.union(creatorSceneValidator, playerSceneValidator, v.null()),
  handler: async (ctx, args) => {
    const scene = await ctx.db.get(args.id);
    if (!scene || !await canReadScene(ctx, scene, args)) return null;
    return scene.creatorId === await getCurrentUserIdOrNull(ctx)
      ? { ...scene, isCreator: true as const }
      : toPlayerScene(scene);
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
    thumbnailUrl: v.optional(v.string()),
  },
  returns: v.id("scenes"),
  handler: async (ctx, args) => {
    await assertCreatorMatchesIdentity(ctx, args.creatorId);
    if (args.name.length > MAX_SCENE_NAME_LENGTH) {
      throw new ConvexError(`Scene names must be at most ${MAX_SCENE_NAME_LENGTH} characters.`);
    }
    if (Math.max(args.mapUrl.length, args.thumbnailUrl?.length ?? 0) > MAX_MAP_URL_LENGTH) {
      throw new ConvexError("The map image address is too long.");
    }
    await limitSceneWrite(ctx, "createScene", args.creatorId);
    return await ctx.db.insert("scenes", {
      creatorId: args.creatorId,
      name: args.name,
      mapUrl: args.mapUrl,
      thumbnailUrl: args.thumbnailUrl,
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
    await ctx.db.patch(args.id, { thumbnailUrl: args.thumbnailUrl });
    return true;
  },
});

/**
 * Patch the lights and mirrors arrays on an existing scene.
 * Only the scene's creator is allowed to perform this operation.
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
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    await assertCreatorMatchesIdentity(ctx, args.creatorId);
    const scene = await ctx.db.get(args.id);
    if (!scene) {
      throw new Error("Scene not found");
    }
    if (scene.creatorId !== args.creatorId) {
      throw new Error("Unauthorized: only the scene creator can update this scene");
    }
    await limitSceneActivity(ctx, "sceneEdit", args.creatorId);

    const effects = await assertSceneEffectInstances(ctx, scene, args.effects ?? [], "a scene");
    const change = {
      lights: args.lights,
      mirrors: args.mirrors,
      effects,
      tokenTemplates: args.tokenTemplates,
      // Repair rather than refuse, so one bad token cannot block a DM's whole save.
      tokens: repairTokenPositions(args.tokens),
      updatedAt: Date.now(),
    };
    assertSceneSize(scene, change);
    await ctx.db.patch(args.id, change);

    return null;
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

    await ctx.db.patch(args.id, {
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

    await ctx.db.patch(args.id, {
      presets: updatedPresets,
      updatedAt: Date.now(),
    });

    return null;
  },
});
