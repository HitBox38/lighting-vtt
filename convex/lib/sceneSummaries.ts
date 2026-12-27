import type { IndexRange, IndexRangeBuilder, WithoutSystemFields } from "convex/server";
import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";

/**
 * Library lists read small `sceneSummaries` rows instead of whole scenes. Older deployments write scenes without
 * touching those rows, so a row alone proves nothing. What makes a list right:
 *
 * - `sceneSummaryMarks.upTo`: every scene of that creator last saved at or before it has a correct summary.
 * - Every save sets `updatedAt` to about now, so a scene that anything saves later is above the mark.
 * - Above the mark, the list also reads what lies between the summaries in `by_creatorId_and_updatedAt`. That is
 *   empty and free, unless a scene has no summary for its latest save. Such a scene is read in full.
 *
 * Creators without a mark get their whole scenes read, as before summaries existed.
 */

/**
 * How far a mark stays behind the clock. Covers writes in flight, clocks that differ between servers, and jobs
 * that store the time of an earlier change.
 */
const MARK_DELAY_MS = 60 * 60_000;
export const nextMark = () => Date.now() - MARK_DELAY_MS;

/** What scene lists show, without the scene's contents. */
const summarize = (scene: Doc<"scenes">) => ({
  sceneId: scene._id,
  sceneCreationTime: scene._creationTime,
  creatorId: scene.creatorId,
  name: scene.name,
  mapUrl: scene.mapUrl,
  thumbnailUrl: scene.thumbnailUrl,
  updatedAt: scene.updatedAt,
  lightCount: scene.lights.length,
  presetCount: scene.presets.length,
});

/** Returns the summary it replaced. */
export async function saveSceneSummary(ctx: MutationCtx, scene: Doc<"scenes">) {
  const summary = summarize(scene);
  const stored = await ctx.db.query("sceneSummaries")
    .withIndex("by_sceneId", (q) => q.eq("sceneId", scene._id))
    .unique();
  if (!stored) await ctx.db.insert("sceneSummaries", summary);
  else if ((Object.keys(summary) as Array<keyof typeof summary>).some((key) => summary[key] !== stored[key])) {
    await ctx.db.replace(stored._id, summary);
  }
  return stored;
}

async function findMark(ctx: QueryCtx, creatorId: string) {
  return await ctx.db.query("sceneSummaryMarks").withIndex("by_creatorId", (q) => q.eq("creatorId", creatorId)).unique();
}

/** Call only when every scene of the creator saved at or before `upTo` has a correct summary. */
export async function setMark(ctx: MutationCtx, creatorId: string, upTo: number) {
  const mark = await findMark(ctx, creatorId);
  if (!mark) await ctx.db.insert("sceneSummaryMarks", { creatorId, upTo });
  else if (mark.upTo < upTo) await ctx.db.patch(mark._id, { upTo });
}

type ScenesOfCreator = IndexRangeBuilder<Doc<"scenes">, ["creatorId", "updatedAt", "_creationTime"], 1>;
type ScenePosition = Pick<Doc<"sceneSummaries">, "updatedAt" | "sceneCreationTime">;

/** Queries for the scenes above `from` and up to `to` that are not at the position of one of these summaries. */
function scenesBetween(ctx: QueryCtx, creatorId: string, summaries: ScenePosition[], from: number, to: number) {
  const scenes = (range: (q: ScenesOfCreator) => IndexRange) => ctx.db.query("scenes")
    .withIndex("by_creatorId_and_updatedAt", (q) => range(q.eq("creatorId", creatorId)));
  const positions = [
    { updatedAt: from, sceneCreationTime: Infinity },
    ...[...summaries].sort((a, b) => a.updatedAt - b.updatedAt || a.sceneCreationTime - b.sceneCreationTime),
    { updatedAt: to, sceneCreationTime: Infinity },
  ];
  return positions.slice(1).flatMap((end, index) => {
    const start = positions[index];
    // Scenes saved in the same millisecond are ordered by `_creationTime`.
    if (start.updatedAt === end.updatedAt) {
      return [scenes((q) => q.eq("updatedAt", end.updatedAt).gt("_creationTime", start.sceneCreationTime).lt("_creationTime", end.sceneCreationTime))];
    }
    return [
      scenes((q) => q.eq("updatedAt", start.updatedAt).gt("_creationTime", start.sceneCreationTime)),
      scenes((q) => q.gt("updatedAt", start.updatedAt).lt("updatedAt", end.updatedAt)),
      scenes((q) => q.eq("updatedAt", end.updatedAt).lt("_creationTime", end.sceneCreationTime)),
    ];
  });
}

/** Moves the mark up, so lists have few summaries above it to check. Repairs a summary instead when one is missing or outdated. */
async function raiseMark(ctx: MutationCtx, creatorId: string) {
  const mark = await findMark(ctx, creatorId);
  const upTo = nextMark();
  if (!mark || mark.upTo >= upTo) return;
  const summaries = await ctx.db.query("sceneSummaries")
    .withIndex("by_creatorId_and_updatedAt", (q) => q.eq("creatorId", creatorId).gt("updatedAt", mark.upTo).lte("updatedAt", upTo))
    .collect();
  // One at a time: a save must not read more than one scene that is not its own.
  for (const scenes of scenesBetween(ctx, creatorId, summaries, mark.upTo, upTo)) {
    const unsummarized = await scenes.first();
    if (unsummarized) return void await saveSceneSummary(ctx, unsummarized);
  }
  await ctx.db.patch(mark._id, { upTo });
}

export async function insertScene(ctx: MutationCtx, fields: WithoutSystemFields<Doc<"scenes">>): Promise<Id<"scenes">> {
  const { creatorId } = fields;
  const isFirst = !await findMark(ctx, creatorId) &&
    !await ctx.db.query("scenes").withIndex("by_creatorId", (q) => q.eq("creatorId", creatorId)).first();
  if (isFirst) await setMark(ctx, creatorId, nextMark());
  const id = await ctx.db.insert("scenes", fields);
  await saveSceneSummary(ctx, (await ctx.db.get(id))!);
  await raiseMark(ctx, creatorId);
  return id;
}

/** Use this for every change to a field that `summarize` reads. `tests/sceneSummaries.test.ts` checks that. */
export async function patchScene(ctx: MutationCtx, scene: Doc<"scenes">, change: Partial<WithoutSystemFields<Doc<"scenes">>>) {
  await ctx.db.patch(scene._id, change);
  const replaced = await saveSceneSummary(ctx, { ...scene, ...change });
  // Only the first save of a scene in a while puts another summary above the mark.
  if (!replaced || replaced.updatedAt <= nextMark()) await raiseMark(ctx, scene.creatorId);
}

/** Summaries of all scenes of a creator, oldest first. */
export async function listSceneSummaries(ctx: QueryCtx, creatorId: string) {
  const mark = await findMark(ctx, creatorId);
  if (!mark) {
    const scenes = await ctx.db.query("scenes").withIndex("by_creatorId", (q) => q.eq("creatorId", creatorId)).collect();
    return scenes.map(summarize);
  }
  const stored = await ctx.db.query("sceneSummaries")
    .withIndex("by_creatorId_and_updatedAt", (q) => q.eq("creatorId", creatorId))
    .collect();
  const recent = stored.filter((summary) => summary.updatedAt > mark.upTo);
  const unsummarized = (await Promise.all(
    scenesBetween(ctx, creatorId, recent, mark.upTo, Infinity).map((scenes) => scenes.collect()),
  )).flat();
  const outdated = new Set(unsummarized.map((scene) => scene._id));
  return [...stored.filter((summary) => !outdated.has(summary.sceneId)), ...unsummarized.map(summarize)]
    .sort((a, b) => a.sceneCreationTime - b.sceneCreationTime);
}
