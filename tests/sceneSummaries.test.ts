import { afterEach, expect, setSystemTime, test } from "bun:test";
import type { FunctionArgs } from "convex/server";
import { convexTest } from "convex-test";
import { resolve } from "node:path";
import ts from "typescript";
import { api, internal } from "../convex/_generated/api";
import type { Doc, Id } from "../convex/_generated/dataModel";
import schema from "../convex/schema";
import { registerRateLimiter } from "./helpers/rateLimiter";

const modules = {
  "../convex/_generated/server.ts": () => import("../convex/_generated/server"),
  "../convex/players.ts": () => import("../convex/players"),
  "../convex/scenes.ts": () => import("../convex/scenes"),
};
const light = { id: "light", type: "radial" as const, x: 0, y: 0, radius: 1, color: "#ffffff", intensity: 1 };
const preset = { id: "preset", name: "Dusk", lights: [light], mirrors: [] };

const HOUR = 60 * 60_000;

async function setup() {
  const t = convexTest(schema, modules);
  await registerRateLimiter(t);
  const dm = t.withIdentity({ subject: "dm" });
  /** Written directly, as by a deployment that does not know about summaries. */
  const oldScene = (name: string, updatedAt: number, creatorId = "dm") => t.run((ctx) => ctx.db.insert("scenes", {
    creatorId, name, mapUrl: "map", lights: [], mirrors: [], presets: [], updatedAt,
    tokens: [{ id: "hero", templateId: "template", x: 0, y: 0 }], activePlayerIds: ["p"],
    players: [{ id: "p", clerkUserId: "player", playerName: "Player", characterName: "Hero", tokenInstanceIds: ["hero"] }],
  }));
  const oldChange = (id: Id<"scenes">, change: Partial<Doc<"scenes">>) => t.run((ctx) => ctx.db.patch(id, change));
  /** The list must equal what the scenes themselves say. Returns the names. */
  const list = async (creatorId = "dm") => {
    const caller = t.withIdentity({ subject: creatorId });
    const summaries = await caller.query(api.scenes.getSummariesByCreatorId, { creatorId });
    const scenes = await caller.query(api.scenes.getByCreatorId, { creatorId });
    expect(summaries).toEqual(scenes.map(({ _id, _creationTime, name, mapUrl, thumbnailUrl, updatedAt, lights, presets }) => ({
      _id, _creationTime, name, mapUrl, updatedAt, lightCount: lights.length, presetCount: presets.length, ...(thumbnailUrl ? { thumbnailUrl } : {}),
    })));
    return summaries.map((scene) => scene.name);
  };
  /** Scenes whose stored summary is missing or outdated. */
  const unsummarized = () => t.run(async (ctx) => {
    const rows = await ctx.db.query("sceneSummaries").collect();
    return (await ctx.db.query("scenes").collect()).filter((scene) => !rows.some((row) =>
      row.sceneId === scene._id && row.updatedAt === scene.updatedAt && row.thumbnailUrl === scene.thumbnailUrl &&
      row.lightCount === scene.lights.length && row.presetCount === scene.presets.length)).map((scene) => scene.name);
  });
  const marks = () => t.run(async (ctx) =>
    Object.fromEntries((await ctx.db.query("sceneSummaryMarks").collect()).map((mark) => [mark.creatorId, mark.upTo])));
  /** Runs one page of the backfill and drops the job for the next one, as if it stopped there. */
  const backfillPage = async (next?: BackfillPosition) => {
    await t.mutation(internal.scenes.backfillSummaries, { next });
    return await t.run(async (ctx) => {
      const job = (await ctx.db.system.query("_scheduled_functions").collect()).find(({ state }) => state.kind === "pending");
      if (job) await ctx.scheduler.cancel(job._id);
      return (job?.args[0] as { next: BackfillPosition } | undefined)?.next;
    });
  };
  const backfill = async () => { for (let next = await backfillPage(); next; next = await backfillPage(next)); };
  return { t, dm, oldScene, oldChange, list, unsummarized, marks, backfillPage, backfill };
}
type BackfillPosition = FunctionArgs<typeof internal.scenes.backfillSummaries>["next"];

afterEach(() => { setSystemTime(); });

test("every mutation that changes what lists show keeps the summary in step", async () => {
  const { t, dm, list, unsummarized } = await setup();
  const id = await dm.mutation(api.scenes.create, { creatorId: "dm", name: "New", mapUrl: "map" });
  const inStep = async () => { expect(await list()).toEqual(["New"]); expect(await unsummarized()).toEqual([]); };
  await inStep();
  await dm.mutation(api.scenes.update, {
    id, creatorId: "dm", lights: [light], mirrors: [], tokenTemplates: [], tokens: [{ id: "hero", templateId: "template", x: 0, y: 0 }],
  });
  await inStep();
  await dm.mutation(api.scenes.savePreset, { id, creatorId: "dm", preset });
  await inStep();
  await dm.mutation(api.scenes.setThumbnail, { id, thumbnailUrl: "small" });
  await inStep();
  await dm.mutation(api.scenes.deletePreset, { id, creatorId: "dm", presetId: "preset" });
  await inStep();
  await t.run((ctx) => ctx.db.patch(id, {
    activePlayerIds: ["p"], players: [{ id: "p", clerkUserId: "player", playerName: "Player", characterName: "Hero", tokenInstanceIds: ["hero"] }],
  }));
  await t.withIdentity({ subject: "player" }).mutation(api.players.moveToken, { sceneId: id, playerId: "p", tokenId: "hero", x: 5, y: 5 });
  await inStep();
  expect(await t.run((ctx) => ctx.db.query("sceneSummaries").collect())).toHaveLength(1);
});

test("scenes written by a deployment without summaries are listed, and never outdated", async () => {
  const { dm, oldScene, oldChange, list, unsummarized, backfill } = await setup();
  const now = Date.now();
  expect(await list()).toEqual([]);
  const [a, b, c, d] = [await oldScene("a", now - 9 * HOUR), await oldScene("b", now), await oldScene("c", now), await oldScene("d", now + 30)];
  expect(await list()).toEqual(["a", "b", "c", "d"]);
  await backfill();
  expect(await list()).toEqual(["a", "b", "c", "d"]);
  expect(await unsummarized()).toEqual([]);

  // Rolled back: saved again before, in the same millisecond as, between and after scenes that have a summary.
  for (const [id, updatedAt] of [[a, now + 30], [b, now + 10], [c, now + 10], [d, now + 5], [a, now + 40]] as const) {
    await oldChange(id, { updatedAt, lights: [light], presets: [preset] });
    expect(await list()).toEqual(["a", "b", "c", "d"]);
  }
  await oldScene("e", now + 10);
  await oldScene("f", now + 40);
  expect(await list()).toEqual(["a", "b", "c", "d", "e", "f"]);
  // The next save with summaries is right too, also next to outdated ones.
  await dm.mutation(api.scenes.savePreset, { id: b, creatorId: "dm", preset });
  expect(await list()).toEqual(["a", "b", "c", "d", "e", "f"]);
});

test("the mark follows the clock, and never passes a scene without a correct summary", async () => {
  const { dm, oldScene, oldChange, list, unsummarized, marks } = await setup();
  const start = Date.now();
  const at = (hours: number) => { setSystemTime(start + hours * HOUR); return start + hours * HOUR; };
  const save = (id: Id<"scenes">) => dm.mutation(api.scenes.savePreset, { id, creatorId: "dm", preset });
  at(0);
  const first = await dm.mutation(api.scenes.create, { creatorId: "dm", name: "first", mapUrl: "map" });
  const second = await dm.mutation(api.scenes.create, { creatorId: "dm", name: "second", mapUrl: "map" });
  expect(await marks()).toEqual({ dm: start - HOUR });
  at(3);
  await save(first);
  expect(await marks()).toEqual({ dm: start + 2 * HOUR });
  at(3.5);
  await save(first);
  expect(await marks()).toEqual({ dm: start + 2 * HOUR });

  // Two saves by an older deployment. Each later save repairs one, and only then the mark goes on.
  await oldChange(second, { updatedAt: at(4), name: "second, changed" });
  await oldScene("third", at(4.1));
  for (const [hours, missing, mark] of [[6, 1, 2], [8, 0, 2], [10, 0, 9]]) {
    at(hours);
    expect(await list()).toEqual(["first", "second, changed", "third"]);
    await save(first);
    expect(await unsummarized()).toHaveLength(missing);
    expect(await marks()).toEqual({ dm: start + mark * HOUR });
  }
  expect(await list()).toEqual(["first", "second, changed", "third"]);
});

test("the list is right at every step of the backfill, which may stop and start again", async () => {
  const { t, dm, oldScene, oldChange, list, unsummarized, marks, backfillPage, backfill } = await setup();
  const names = Array.from({ length: 15 }, (_, index) => `scene ${index}`);
  const ids: Array<Id<"scenes">> = [];
  for (const [index, name] of names.entries()) ids.push(await oldScene(name, 1000 - index % 7));
  await oldScene("other", 1000, "another dm");
  const right = async () => {
    expect(await list("another dm")).toEqual(["other"]);
    expect(await list()).toEqual(names);
  };

  await backfillPage(await backfillPage());
  expect(await unsummarized()).toHaveLength(8);
  // "dm" is halfway, so only the creator before has a mark.
  expect(Object.keys(await marks())).toEqual(["another dm"]);
  await right();
  // Saved while it stands still: by an older deployment, and by this one.
  names[0] = "renamed";
  await oldChange(ids[0], { updatedAt: Date.now(), name: "renamed" });
  await dm.mutation(api.scenes.savePreset, { id: ids[14], creatorId: "dm", preset });
  names.push("created");
  await dm.mutation(api.scenes.create, { creatorId: "dm", name: "created", mapUrl: "map" });
  expect(Object.keys(await marks())).toEqual(["another dm"]);
  await right();

  await backfill();
  expect(await unsummarized()).toEqual([]);
  expect(Object.keys(await marks()).sort()).toEqual(["another dm", "dm"]);
  await right();
  const rows = await t.run((ctx) => ctx.db.query("sceneSummaries").collect());
  await backfill();
  // Nothing to repair, nothing written.
  expect(await t.run((ctx) => ctx.db.query("sceneSummaries").collect())).toEqual(rows);
});

test("the list is right while token moves are saved next to the scene, and after the job writes them into it", async () => {
  process.env.SPLIT_TOKEN_MOVES = "true";
  try {
    const { t, dm, list, unsummarized } = await setup();
    const id = await dm.mutation(api.scenes.create, { creatorId: "dm", name: "Table", mapUrl: "map" });
    const save = (x: number) => dm.mutation(api.scenes.update, {
      id, creatorId: "dm", lights: [light], mirrors: [], tokenTemplates: [], tokens: [{ id: "hero", templateId: "template", x, y: 0 }],
    });
    await save(0);
    await save(5);
    expect(await list()).toEqual(["Table"]);
    const moves = (await t.run((ctx) => ctx.db.query("tokenMoves").first()))!;
    expect(moves.moved).toHaveLength(1);
    // The job stores the time of the move, which can be long ago.
    setSystemTime(Date.now() + 3 * HOUR);
    await t.mutation(internal.scenes.foldMoves, { sceneId: id, startedAt: moves.startedAt });
    expect((await t.run((ctx) => ctx.db.get(id)))!.tokens![0].x).toBe(5);
    expect(await list()).toEqual(["Table"]);
    expect(await unsummarized()).toEqual([]);
  } finally {
    delete process.env.SPLIT_TOKEN_MOVES;
  }
});

/** Fields of a scene that its summary depends on. */
const SHOWN = ["creatorId", "name", "mapUrl", "thumbnailUrl", "updatedAt", "lights", "presets"];
const convexDir = resolve(import.meta.dir, "../convex");

/** Type-checks convex/ to find database writes outside lib/sceneSummaries.ts that can make a summary outdated. Returns "file:line". */
function sceneWritesWithoutSummary(added?: { file: string; text: string }) {
  const { options, fileNames } = ts.parseJsonConfigFileContent(
    ts.readConfigFile(resolve(convexDir, "tsconfig.json"), ts.sys.readFile).config, ts.sys, convexDir,
  );
  const host = ts.createCompilerHost(options);
  const addedPath = added && resolve(convexDir, added.file).replaceAll("\\", "/");
  const { getSourceFile, fileExists } = host;
  host.fileExists = (path) => path === addedPath || fileExists(path);
  host.getSourceFile = (path, ...rest) => path === addedPath ? ts.createSourceFile(path, added!.text, ts.ScriptTarget.ESNext, true) : getSourceFile(path, ...rest);
  const program = ts.createProgram(addedPath ? [...fileNames, addedPath] : fileNames, options, host);
  const checker = program.getTypeChecker();

  const mayBeScene = (table: ts.Type): boolean => table.isUnion() ? table.types.some(mayBeScene)
    : table.isStringLiteral() ? table.value === "scenes" : true;
  const found: string[] = [];
  for (const source of program.getSourceFiles()) {
    const file = source.fileName.replaceAll("\\", "/");
    if (!file.startsWith(convexDir.replaceAll("\\", "/")) || file.includes("/_generated/") || file.endsWith("/lib/sceneSummaries.ts")) continue;
    const visit = (node: ts.Node): void => {
      ts.forEachChild(node, visit);
      if (!ts.isCallExpression(node) || !ts.isPropertyAccessExpression(node.expression)) return;
      const method = node.expression.name.text;
      if (!["insert", "patch", "replace", "delete"].includes(method) || !/\bdb$/.test(node.expression.expression.getText(source))) return;
      // Either `(table, ...)` or `(id, ...)`, where the type of an id names its table.
      const first = checker.getTypeAtLocation(node.arguments[0]);
      const idTable = first.getProperty("__tableName");
      if (!mayBeScene(idTable ? checker.getTypeOfSymbol(idTable) : first)) return;
      if (method === "patch") {
        const change = checker.getTypeAtLocation(node.arguments[node.arguments.length - 1]);
        const isKnown = (change.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown)) === 0;
        if (isKnown && !change.getProperties().some(({ name }) => SHOWN.includes(name))) return;
      }
      found.push(`${file.slice(convexDir.length + 1)}:${source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1}`);
    };
    visit(source);
  }
  return found;
}

test("no code changes what lists show without going through lib/sceneSummaries.ts", () => {
  const forgotten = `import type { Id } from "./_generated/dataModel";
import type { MutationCtx } from "./_generated/server";
export async function forgotten(ctx: MutationCtx, id: Id<"scenes">, user: Id<"uploadUsage">, change: { name: string }) {
  await ctx.db.patch(id, { updatedAt: 1 });
  await ctx.db.patch("scenes", id, change);
  await ctx.db.delete(id);
  await ctx.db.patch(id, { inviteCode: "not shown in lists" });
  await ctx.db.delete(user);
}`;
  // Fix a failure here with `patchScene` or `insertScene`. Code that deletes scenes must delete their summary too.
  expect(sceneWritesWithoutSummary({ file: "forgotten.ts", text: forgotten })).toEqual(["forgotten.ts:4", "forgotten.ts:5", "forgotten.ts:6"]);
}, 240_000);
