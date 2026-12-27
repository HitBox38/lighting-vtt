import { compareValues } from "convex/values";
import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import { internal } from "../_generated/api";
import { isMoveOf } from "../../shared/index";
import { patchScene } from "./sceneSummaries";

const FOLD_DELAY_MS = 5 * 60_000;
/** Autosave sends an edit 2 seconds after it was made, so a save sooner than that is no answer to the player's move. */
const UNSEEN_MOVE_MS = 2000;

export async function findTokenMoves(ctx: QueryCtx | MutationCtx, sceneId: Id<"scenes">) {
  return await ctx.db.query("tokenMoves")
    .withIndex("by_sceneId", (q) => q.eq("sceneId", sceneId))
    .first();
}

/** Off: every move is written into the scene, as before this table existed. */
export const splitTokenMoves = () => process.env.SPLIT_TOKEN_MOVES === "true";

/** Pages take a scene over when its `updatedAt` changes, so it must differ from both stored ones. */
export const nextUpdatedAt = (scene: Doc<"scenes">, row: Doc<"tokenMoves"> | null) =>
  Math.max(Date.now(), row ? Math.max(scene.updatedAt, row.updatedAt) + 1 : 0);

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

/**
 * Saves where `tokens` stand, without rewriting the scene, which would send all of it to everyone at the table again.
 * `replaced` is the spot that a player's move left.
 */
export async function saveTokenMoves(
  ctx: MutationCtx,
  scene: Doc<"scenes">,
  row: Doc<"tokenMoves"> | null,
  tokens: NonNullable<Doc<"scenes">["tokens"]>,
  replaced?: { id: string; x: number; y: number },
) {
  const updatedAt = nextUpdatedAt(scene, row);
  if (!splitTokenMoves()) {
    await patchScene(ctx, scene, { tokens, updatedAt });
    if (row?.moved.length) await ctx.db.patch(row._id, { moved: [] });
    return;
  }
  const moved = (scene.tokens ?? []).flatMap((stored, index) => {
    const { id, x, y } = tokens[index];
    const earlier = row?.moved.find((move) => isMoveOf(stored, move) && move.x === x && move.y === y);
    const left = replaced?.id === id ? { x: replaced.x, y: replaced.y, at: Date.now() } : earlier?.replaced;
    if (!left && x === stored.x && y === stored.y) return [];
    return [{ id, x, y, from: { x: stored.x, y: stored.y }, hidden: stored.hidden, replaced: left }];
  });
  // A job that is this late was lost, for example while an older version was deployed.
  const hasJob = row && row.moved.length > 0 && updatedAt - row.startedAt < 2 * FOLD_DELAY_MS;
  const startedAt = hasJob ? row.startedAt : updatedAt;
  if (row) await ctx.db.patch(row._id, { moved, updatedAt, startedAt });
  else await ctx.db.insert("tokenMoves", { sceneId: scene._id, creatorId: scene.creatorId, moved, updatedAt, startedAt });
  if (!hasJob) await ctx.scheduler.runAfter(FOLD_DELAY_MS, internal.scenes.foldMoves, { sceneId: scene._id, startedAt });
}
