import { compareValues } from "convex/values";
import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import { internal } from "../_generated/api";
import { withTokenMoves } from "../../shared/index";

const FOLD_DELAY_MS = 5 * 60_000;
/** Autosave sends an edit 2 seconds after it was made, so a save sooner than that is no answer to the player's move. */
const UNSEEN_MOVE_MS = 2000;

export async function findTokenMoves(ctx: QueryCtx | MutationCtx, sceneId: Id<"scenes">) {
  return await ctx.db.query("tokenMoves")
    .withIndex("by_sceneId", (q) => q.eq("sceneId", sceneId))
    .first();
}

/** For mutations that set the scene's `updatedAt`: moves older than that no longer count, so they go into the scene. */
export function foldTokenMoves(scene: Doc<"scenes">, row: Doc<"tokenMoves"> | null) {
  return { tokens: withTokenMoves(scene, row).tokens, updatedAt: Math.max(Date.now(), (row?.updatedAt ?? 0) + 1) };
}

type SceneState = Pick<Doc<"scenes">, "lights" | "mirrors" | "effects" | "tokenTemplates" | "tokens">;

const withoutPositions = ({ lights, mirrors, effects = [], tokenTemplates = [], tokens = [] }: SceneState) =>
  ({ lights, mirrors, effects, tokenTemplates, tokens: tokens.map((token) => ({ ...token, x: 0, y: 0 })) });

/** Whether both hold the same scene, apart from where the tokens stand. */
export const onlyPositionsDiffer = (scene: SceneState, next: SceneState) =>
  compareValues(withoutPositions(scene), withoutPositions(next)) === 0;

/** A save that was on its way while a player moved still has the token's old position; the player's move stays. */
export function keepUnseenMoves<T extends { id: string; x: number; y: number }>(tokens: T[], row: Doc<"tokenMoves"> | null): T[] {
  const recent = (row?.moved ?? []).filter(({ replaced }) => replaced && Date.now() - replaced.at < UNSEEN_MOVE_MS);
  return tokens.map((token) => {
    const move = recent.find(({ id, replaced }) => id === token.id && replaced?.x === token.x && replaced.y === token.y);
    return move ? { ...token, x: move.x, y: move.y } : token;
  });
}

/** Saves positions without rewriting the scene, which would send all of it to everyone at the table again. */
export async function saveTokenMoves(
  ctx: MutationCtx,
  scene: Doc<"scenes">,
  row: Doc<"tokenMoves"> | null,
  moves: Doc<"tokenMoves">["moved"],
) {
  const live = row && row.updatedAt > scene.updatedAt ? row : null;
  const updatedAt = Math.max(Date.now(), (live ?? scene).updatedAt + 1);
  const ids = new Set(moves.map((move) => move.id));
  const moved = [...(live?.moved ?? []).filter((move) => !ids.has(move.id)), ...moves];
  // Set this 5 minutes before going back to a version without this table: by then every scene holds its own positions.
  if (process.env.TOKEN_MOVES_IN_SCENE === "true") {
    await ctx.db.patch(scene._id, { tokens: withTokenMoves(scene, { updatedAt, moved }).tokens, updatedAt });
    return;
  }
  const startedAt = live?.startedAt ?? updatedAt;
  if (row) await ctx.db.patch(row._id, { moved, updatedAt, startedAt });
  else await ctx.db.insert("tokenMoves", { sceneId: scene._id, creatorId: scene.creatorId, moved, updatedAt, startedAt });
  if (!live) await ctx.scheduler.runAfter(FOLD_DELAY_MS, internal.scenes.foldMoves, { sceneId: scene._id, startedAt });
}
