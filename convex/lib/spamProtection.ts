import { HOUR, MINUTE, RateLimiter } from "@convex-dev/rate-limiter";
import { ConvexError, getDocumentSize } from "convex/values";
import { components } from "../_generated/api";
import type { Doc } from "../_generated/dataModel";
import type { MutationCtx } from "../_generated/server";

// Separate burst allowances from sustained rates so table setup stays quick.
// Keys must come from verified identities or an authorized scene, never guest tokens.
export const spamLimiter = new RateLimiter(components.rateLimiter, {
  createScene: { kind: "token bucket", rate: 30, period: HOUR, capacity: 10 },
  joinScene: { kind: "token bucket", rate: 30, period: HOUR, capacity: 20 },
  // Only verified seats can transfer. Switching tabs must not spend the table's enrollment budget.
  resumeGuestSeat: { kind: "token bucket", rate: 6, period: MINUTE, capacity: 3 },
  uploadFile: { kind: "token bucket", rate: 120, period: HOUR, capacity: 30 },
  // Separate, so library pictures never use up the allowance for maps and tokens.
  uploadThumbnail: { kind: "token bucket", rate: 120, period: HOUR, capacity: 30 },
  // One per map, however many tiles it has.
  uploadMapTiles: { kind: "token bucket", rate: 20, period: HOUR, capacity: 10 },
  deleteFile: { kind: "token bucket", rate: 120, period: HOUR, capacity: 30 },
  // Autosave waits for 2 quiet seconds, so one tab can save at most 30 times a minute.
  sceneEdit: { kind: "token bucket", rate: 120, period: MINUTE, capacity: 120 },
  // A player sends one move per finished drag. The second budget covers all of a DM's tables.
  playerMove: { kind: "token bucket", rate: 120, period: MINUTE, capacity: 60 },
  tableMoves: { kind: "token bucket", rate: 600, period: MINUTE, capacity: 600 },
  // Each DM tab sends a heartbeat every 20 seconds.
  dmHeartbeat: { kind: "token bucket", rate: 60, period: MINUTE, capacity: 60 },
});

export async function limitSceneWrite(
  ctx: MutationCtx,
  name: "createScene" | "joinScene",
  key: string,
) {
  const result = await spamLimiter.limit(ctx, name, { key });
  if (!result.ok) {
    const seconds = Math.max(1, Math.ceil(result.retryAfter / 1000));
    throw new ConvexError(`Too many ${name === "createScene" ? "new scenes" : "new players joining this scene"}. Try again in ${seconds} seconds.`);
  }
}

/**
 * Call only after authorizing the caller for `key`. The structured error lets
 * autosave wait and retry; `message` is what people see.
 */
export async function limitSceneActivity(
  ctx: MutationCtx,
  name: "sceneEdit" | "playerMove" | "tableMoves" | "dmHeartbeat" | "resumeGuestSeat",
  key: string,
) {
  const result = await spamLimiter.limit(ctx, name, { key });
  if (!result.ok) {
    const seconds = Math.max(1, Math.ceil(result.retryAfter / 1000));
    throw new ConvexError({
      kind: "RateLimited",
      name,
      retryAfter: result.retryAfter,
      message: name === "resumeGuestSeat"
        ? `This seat switched tabs too quickly. Try again in ${seconds} ${seconds === 1 ? "second" : "seconds"}.`
        : `Too many changes at once. Try again in ${seconds} seconds.`,
    });
  }
}

/**
 * A scene with 100 lights, 50 mirrors, 32 effects, 300 tokens, 100 templates and
 * 8 full presets is about 420 KiB. Convex itself stops at 1 MiB per document.
 */
export const MAX_SCENE_BYTES = 512 * 1024;

/** Scenes already over the limit stay editable as long as a change does not make them bigger. */
export function assertSceneSize(scene: Doc<"scenes">, change: Partial<Doc<"scenes">>) {
  // Older scenes may lack these arrays; storing them empty is not growth.
  const current = { effects: [], tokenTemplates: [], tokens: [], ...scene };
  const size = getDocumentSize({ ...current, ...change });
  if (size > MAX_SCENE_BYTES && size > getDocumentSize(current)) {
    throw new ConvexError("This scene is too large to save. Remove some lights, tokens, effects or presets, then try again.");
  }
}

export const MAX_SCENE_NAME_LENGTH = 200;
export const MAX_MAP_URL_LENGTH = 2048;
export const MAX_SCENE_PLAYERS = 50;
export const MAX_PLAYER_NAME_LENGTH = 100;
