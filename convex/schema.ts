import { defineSchema, defineTable } from "convex/server";
import { v } from "convex/values";
import { zodToConvex, zodToConvexFields } from "convex-helpers/server/zod4";
import {
  effectDefinitionSchema,
  effectCategorySchema,
  effectInstanceSchema,
  effectKindSchema,
  effectParamSchema,
  effectParamValuesSchema,
} from "../shared/effects";

// ---------------------------------------------------------------------------
// Reusable validators -- exported so convex functions can reference them in
// their `args` and `returns` declarations.
// ---------------------------------------------------------------------------

/** Shared fields present on every light variant. */
const lightBase = {
  id: v.string(),
  x: v.number(),
  y: v.number(),
  radius: v.number(),
  color: v.string(),
  intensity: v.number(),
  locked: v.optional(v.boolean()),
  hidden: v.optional(v.boolean()),
};

/** Discriminated union matching the `Light` type in shared/index.ts. */
export const lightValidator = v.union(
  v.object({
    ...lightBase,
    type: v.literal("radial"),
  }),
  v.object({
    ...lightBase,
    type: v.literal("conic"),
    coneAngle: v.number(),
    targetX: v.number(),
    targetY: v.number(),
  }),
  v.object({
    ...lightBase,
    type: v.literal("line"),
    targetX: v.number(),
    targetY: v.number(),
  }),
);

/** Matches the `Mirror` type in shared/index.ts. */
export const mirrorValidator = v.object({
  id: v.string(),
  x1: v.number(),
  y1: v.number(),
  x2: v.number(),
  y2: v.number(),
  locked: v.optional(v.boolean()),
  fixedWidth: v.optional(v.boolean()),
  hidden: v.optional(v.boolean()),
});

// ---------------------------------------------------------------------------
// Effects -- derived from shared/effects.ts, never hand-mirrored.
// ---------------------------------------------------------------------------

/** Matches `EffectInstance` in shared/effects.ts. */
export const effectInstanceValidator = zodToConvex(effectInstanceSchema);
/** Matches `EffectParam` in shared/effects.ts. */
export const effectParamValidator = zodToConvex(effectParamSchema);
/** Matches `EffectParamValues` in shared/effects.ts. */
export const effectParamValuesValidator = zodToConvex(effectParamValuesSchema);
/** Matches `EffectKind` in shared/effects.ts. */
export const effectKindValidator = zodToConvex(effectKindSchema);
export const thumbnailJobFields = {
  effectId: v.id("effects"), version: v.number(), revision: v.number(), generation: v.number(),
  target: v.optional(v.literal("published")),
};
/** Matches `EffectDefinition` in shared/effects.ts (the immutable per-version payload). */
export const effectDefinitionValidator = zodToConvex(effectDefinitionSchema);
/** Field map of `EffectDefinition`, spread into the `effectVersions` table. */
export const effectDefinitionFields = zodToConvexFields(
  effectDefinitionSchema.shape,
);

export const releasedCatalogValidator = v.object({
  name: v.string(), description: v.string(),
  category: v.optional(zodToConvex(effectCategorySchema)),
  thumbnailUrl: v.optional(v.string()), thumbnailKey: v.optional(v.string()),
  thumbnailStorageId: v.optional(v.id("_storage")),
  source: v.optional(v.object({ effectId: v.string(), version: v.number() })),
});
export const effectReleaseFields = {
  publishedVersion: v.optional(v.number()),
  publishedAt: v.optional(v.number()),
  // Boundary for versions exposed by the legacy whole-effect publication model.
  legacyReleasedThrough: v.optional(v.number()),
  releasedCatalog: v.optional(releasedCatalogValidator),
  publicSearchText: v.optional(v.string()),
  publicCategory: v.optional(zodToConvex(effectCategorySchema)),
};

export const effectCatalogFields = {
  category: v.optional(zodToConvex(effectCategorySchema)),
  thumbnailUrl: v.optional(v.string()),
  thumbnailKey: v.optional(v.string()),
  source: v.optional(v.object({ effectId: v.string(), version: v.number() })),
  searchText: v.optional(v.string()),
  starterKey: v.optional(v.string()),
};

export const effectVisibilityValidator = v.union(
  v.literal("private"),
  v.literal("public"),
  /** Set by an admin via `hideEffect`; authors cannot republish a hidden effect. */
  v.literal("hidden"),
);

/** `effects` document including system fields, for query `returns`. */
export const effectDocValidator = v.object({
  ...effectCatalogFields,
  ...effectReleaseFields,
  generatedThumbnailUrl: v.optional(v.string()),
  thumbnailStatus: v.optional(v.string()),
  thumbnailVersion: v.optional(v.number()),
  _id: v.id("effects"),
  _creationTime: v.number(),
  authorId: v.string(),
  authorName: v.optional(v.string()),
  name: v.string(),
  description: v.string(),
  kind: effectKindValidator,
  visibility: effectVisibilityValidator,
  latestVersion: v.number(),
  createdAt: v.number(),
  updatedAt: v.number(),
});

/** `effectVersions` document including system fields, for query `returns`. */
export const effectVersionDocValidator = v.object({
  _id: v.id("effectVersions"),
  _creationTime: v.number(),
  effectId: v.id("effects"),
  version: v.number(),
  createdAt: v.number(),
  releasedAt: v.optional(v.number()),
  generatedThumbnailStorageId: v.optional(v.id("_storage")),
  ...effectDefinitionFields,
});

/** Matches the `LightPreset` type in shared/index.ts. */
export const presetValidator = v.object({
  id: v.string(),
  name: v.string(),
  lights: v.array(lightValidator),
  mirrors: v.array(mirrorValidator),
  effects: v.optional(v.array(effectInstanceValidator)),
});

/** Matches the `TokenTemplate` type in shared/index.ts. */
export const tokenTemplateValidator = v.object({
  id: v.string(),
  name: v.string(),
  imageUrl: v.string(),
  imageKey: v.string(),
  borderColor: v.string(),
});

/** Matches the `TokenInstance` type in shared/index.ts. */
export const tokenInstanceValidator = v.object({
  id: v.string(),
  templateId: v.string(),
  x: v.number(),
  y: v.number(),
  size: v.optional(v.number()),
  hidden: v.optional(v.boolean()),
  initiative: v.optional(v.number()),
});

/** Matches the `ScenePlayer` type in shared/index.ts. */
export const scenePlayerValidator = v.object({
  id: v.string(),
  playerName: v.string(),
  characterName: v.string(),
  clerkUserId: v.optional(v.string()),
  tokenInstanceIds: v.array(v.string()),
});

/**
 * Full scene document validator *including* system fields.
 * Useful as a `returns` validator on queries that return a scene doc.
 */
export const sceneDocValidator = v.object({
  _id: v.id("scenes"),
  _creationTime: v.number(),
  creatorId: v.string(),
  name: v.string(),
  mapUrl: v.string(),
  thumbnailUrl: v.optional(v.string()),
  lights: v.array(lightValidator),
  mirrors: v.array(mirrorValidator),
  effects: v.optional(v.array(effectInstanceValidator)),
  presets: v.array(presetValidator),
  tokenTemplates: v.optional(v.array(tokenTemplateValidator)),
  tokens: v.optional(v.array(tokenInstanceValidator)),
  updatedAt: v.number(),
  inviteCode: v.optional(v.string()),
  players: v.optional(v.array(scenePlayerValidator)),
  dmLastSeen: v.optional(v.number()),
  activePlayerIds: v.optional(v.array(v.string())),
});

// ---------------------------------------------------------------------------
// Schema
// ---------------------------------------------------------------------------

export default defineSchema({
  // Activation is sticky: disabling a rollout flag must never expose private drafts.
  effectReleaseRollout: defineTable({ name: v.literal("versioned"), activatedAt: v.number() }).index("by_name", ["name"]),
  // Populated only by verified UploadThing completion callbacks.
  uploadedFiles: defineTable({
    key: v.string(),
    ownerId: v.string(),
    url: v.string(),
    /** Missing on files recorded before sizes were stored; those count as 0. */
    size: v.optional(v.number()),
    /** Kept after deletion so a repeated callback or delete changes nothing. */
    deletedAt: v.optional(v.number()),
  }).index("by_key", ["key"]),
  /** One small row per account: bytes stored, plus uploads that were started but not finished. */
  uploadUsage: defineTable({
    ownerId: v.string(),
    usedBytes: v.number(),
    reservations: v.array(v.object({ id: v.string(), bytes: v.number(), expiresAt: v.number() })),
  }).index("by_ownerId", ["ownerId"]),
  /** At most one row per scene whose large map is cut into tiles, plus discarded ones waiting for deletion. Players only get a set that is `ready`. See mapTiles.ts. */
  mapTiles: defineTable({
    sceneId: v.id("scenes"),
    ownerId: v.string(),
    width: v.number(),
    height: v.number(),
    status: v.union(v.literal("uploading"), v.literal("ready"), v.literal("discarded")),
    reservationId: v.string(),
    /** Chosen by the tab that uploads, so a tab that lost its set cannot touch the next one. Older sets have none. */
    uploadId: v.optional(v.string()),
    /** `finish` was called, so calling it again does nothing. */
    sent: v.optional(v.boolean()),
    /** Set when ready: where the files are, and each file's key in the order of `mapTileGrid`. */
    baseUrl: v.optional(v.string()),
    keys: v.optional(v.array(v.string())),
  }).index("by_sceneId", ["sceneId"]),
  /**
   * Files of tile sets that are not ready yet. Apart from `uploadedFiles`, so hundreds of completion
   * callbacks do not all rewrite the account's `uploadUsage` row, and no tile can be deleted by itself.
   */
  mapTileFiles: defineTable({
    setId: v.id("mapTiles"),
    index: v.number(),
    key: v.string(),
    url: v.string(),
    size: v.number(),
  }).index("by_setId_and_index", ["setId", "index"]),
  effectThumbnails: defineTable({
    effectId: v.id("effects"),
    // Missing target is the legacy/latest job; published repair uses its own slot.
    target: v.optional(v.literal("published")),
    requestedVersion: v.number(),
    rendererRevision: v.number(),
    generation: v.number(),
    status: v.union(v.literal("pending"), v.literal("rendering"), v.literal("ready"), v.literal("failed"), v.literal("canceled")),
    attempts: v.number(),
    nextRunAt: v.number(),
    dispatchScheduled: v.boolean(),
    startedAt: v.optional(v.number()),
    workId: v.optional(v.string()),
    storageId: v.optional(v.id("_storage")),
    renderedVersion: v.optional(v.number()),
    renderedRevision: v.optional(v.number()),
    failureCategory: v.optional(v.string()),
  }).index("by_effectId", ["effectId"]).index("by_effectId_target", ["effectId", "target"]),
  scenes: defineTable({
    creatorId: v.string(),
    name: v.string(),
    mapUrl: v.string(),
    /** Small picture of the map for library cards. Missing on older scenes until their creator opens them. */
    thumbnailUrl: v.optional(v.string()),
    lights: v.array(lightValidator),
    mirrors: v.array(mirrorValidator),
    effects: v.optional(v.array(effectInstanceValidator)),
    presets: v.array(presetValidator),
    tokenTemplates: v.optional(v.array(tokenTemplateValidator)),
    tokens: v.optional(v.array(tokenInstanceValidator)),
    updatedAt: v.number(),
    inviteCode: v.optional(v.string()),
    players: v.optional(v.array(scenePlayerValidator)),
    /** Legacy: heartbeats now go to `dmPresence`. Read only when a scene has no presence row. */
    dmLastSeen: v.optional(v.number()),
    activePlayerIds: v.optional(v.array(v.string())),
  })
    .index("by_creatorId", ["creatorId"])
    .index("by_creatorId_and_updatedAt", ["creatorId", "updatedAt"])
    .index("by_inviteCode", ["inviteCode"]),

  /** One small row per scene, so scene lists do not read whole scenes. See lib/sceneSummaries.ts. */
  sceneSummaries: defineTable({
    sceneId: v.id("scenes"),
    sceneCreationTime: v.number(),
    creatorId: v.string(),
    name: v.string(),
    mapUrl: v.string(),
    thumbnailUrl: v.optional(v.string()),
    updatedAt: v.number(),
    lightCount: v.number(),
    presetCount: v.number(),
  })
    .index("by_sceneId", ["sceneId"])
    .index("by_creatorId_and_updatedAt", ["creatorId", "updatedAt"]),

  /** Every scene of the creator last saved at or before `upTo` has a correct summary. Clearing this table switches summaries off. */
  sceneSummaryMarks: defineTable({ creatorId: v.string(), upTo: v.number() }).index("by_creatorId", ["creatorId"]),

  /** One row per scene: tokens moved since a job last wrote them into the scene. Used while `SPLIT_TOKEN_MOVES` is on. */
  tokenMoves: defineTable({
    sceneId: v.id("scenes"),
    creatorId: v.string(),
    moved: v.array(v.object({
      id: v.string(),
      x: v.number(),
      y: v.number(),
      /** The position in the scene; the move counts only while it is still there (`isMoveOf`). */
      from: v.object({ x: v.number(), y: v.number() }),
      /** As in the scene, so players are not sent hidden tokens. */
      hidden: v.optional(v.boolean()),
      /** Where a player's move started, to recognize a save by a DM who had not seen it (`keepUnseenMoves`). */
      replaced: v.optional(v.object({ x: v.number(), y: v.number(), at: v.number() })),
    })),
    /** Names the job that writes these moves into the scene. */
    startedAt: v.number(),
    updatedAt: v.number(),
  }).index("by_sceneId", ["sceneId"]),

  /** One row per scene, so a heartbeat neither reads nor rewrites the scene itself. */
  dmPresence: defineTable({
    sceneId: v.id("scenes"),
    creatorId: v.string(),
    lastSeen: v.number(),
  }).index("by_sceneId", ["sceneId"]),

  /**
   * Signed-in players of a scene, so presence can authorize them without the scene.
   * Rows are added when an account joins (or on the scene's first heartbeat) and
   * deleted with the roster entry. The roster stays authoritative when a row is missing.
   */
  scenePlayerAccounts: defineTable({
    sceneId: v.id("scenes"),
    clerkUserId: v.string(),
  }).index("by_sceneId_and_clerkUserId", ["sceneId", "clerkUserId"]),

  // Private capabilities never appear in a scene document or public player roster.
  guestPlayerSessions: defineTable({
    sceneId: v.id("scenes"),
    playerId: v.string(),
    tokenHash: v.string(),
    // Separate from the active tab credential. Only accepted with a valid invite.
    rejoin: v.optional(v.object({ hash: v.string(), expiresAt: v.number() })),
  }).index("by_sceneId_and_playerId", ["sceneId", "playerId"]),

  playerSceneBookmarks: defineTable({
    clerkUserId: v.string(),
    sceneId: v.id("scenes"),
    playerId: v.string(),
    playerName: v.string(),
    characterName: v.string(),
    savedAt: v.number(),
  })
    .index("by_clerkUserId", ["clerkUserId"])
    .index("by_clerkUserId_and_sceneId", ["clerkUserId", "sceneId"]),

  /** Effect metadata. The editable surface is name/description/visibility; code lives in versions. */
  effects: defineTable({
    ...effectCatalogFields,
  ...effectReleaseFields,
    authorId: v.string(),
    /** Display name snapshotted from the Clerk identity at create time; the library shows it. */
    authorName: v.optional(v.string()),
    name: v.string(),
    description: v.string(),
    kind: effectKindValidator,
    visibility: effectVisibilityValidator,
    latestVersion: v.number(),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_public_category", ["visibility", "publicCategory", "publishedAt"])
    .index("by_public_release", ["visibility", "publishedAt"])
    .index("by_public_category_and_name", [
      "visibility",
      "publicCategory",
      "name",
    ])
    .searchIndex("search_public_effects", { searchField: "publicSearchText", filterFields: ["visibility", "publicCategory"] })
    .index("by_author", ["authorId"])
    .index("by_author_and_name", ["authorId", "name"])
    .index("by_visibility_and_name", ["visibility", "name"])
    .index("by_author_and_category", ["authorId", "category", "updatedAt"])
    .index("by_author_and_category_and_name", [
      "authorId",
      "category",
      "name",
    ])
    .index("by_starterKey", ["starterKey"])
    .searchIndex("search_effects", {
      searchField: "searchText",
      filterFields: ["visibility", "authorId", "category"],
    }),

  /** Immutable authored snapshots. Release and generated-image bookkeeping may change. */
  effectVersions: defineTable({
    effectId: v.id("effects"),
    version: v.number(),
    createdAt: v.number(),
    releasedAt: v.optional(v.number()),
  generatedThumbnailStorageId: v.optional(v.id("_storage")),
    ...effectDefinitionFields,
  }).index("by_effect_version", ["effectId", "version"]),

  /** User reports on public effects, reviewed by admins. */
  effectReports: defineTable({
    effectId: v.id("effects"),
    reporterId: v.string(),
    reason: v.string(),
    createdAt: v.number(),
    resolvedAt: v.optional(v.number()),
  })
    .index("by_effect", ["effectId"])
    .index("by_effect_reporter", ["effectId", "reporterId"]),
});
