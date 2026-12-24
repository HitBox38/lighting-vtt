import { afterEach, beforeEach, expect, test } from "bun:test";
import { convexTest } from "convex-test";
import { api } from "../convex/_generated/api";
import type { Id } from "../convex/_generated/dataModel";
import schema from "../convex/schema";
import { effectDefinitionSchema, type EffectDefinition } from "../shared/effects";
import { EFFECT_STARTERS } from "../shared/effectStarters";
import { versionDocToDefinition } from "../shared/effectVersion";
import { newEffectDraft, recoveryDraftSchema, toDefinition } from "../src/pages/EffectEditorPage/hooks/useEffectDraft";
import { registerRateLimiter } from "./helpers/rateLimiter";

const modules = {
  "../convex/_generated/server.ts": () => import("../convex/_generated/server"),
  "../convex/effects.ts": () => import("../convex/effects"),
};

const url = (length: number) => "https://example.com/".padEnd(length, "a");
const script: EffectDefinition = EFFECT_STARTERS.find((starter) => starter.kind === "script")!;
const atLimit = { thumbnailUrl: url(500), thumbnailKey: "k".repeat(200) };
const overLimit = [
  ["thumbnailUrl", { thumbnailUrl: url(501) }],
  ["thumbnailKey", { thumbnailKey: "k".repeat(201) }],
  ["source.effectId", { source: { effectId: "e".repeat(201), version: 1 } }],
] as const;
/** Values stored before the limits existed. */
const oversized = {
  thumbnailUrl: url(200_000),
  thumbnailKey: "k".repeat(200_000),
  source: { effectId: "e".repeat(1_000), version: 1 },
};

beforeEach(() => { process.env.EFFECT_VERSION_RELEASES_ENABLED = "true"; });
afterEach(() => { delete process.env.EFFECT_VERSION_RELEASES_ENABLED; });

async function setup() {
  const t = convexTest(schema, modules);
  await registerRateLimiter(t);
  const author = t.withIdentity({ subject: "author", name: "Author" });
  const insert = (index: number, fields: Partial<EffectDefinition> = {}, visibility: "public" | "private" = "public") =>
    t.run(async (ctx) => {
      const now = 1_800_000_000_000 + index;
      const definition = { ...script, name: `Stored ${String(index).padStart(3, "0")}`, category: "Magic" as const, ...fields };
      const { name, description, kind, category, thumbnailUrl, thumbnailKey, source } = definition;
      const metadata = { name, description, category, thumbnailUrl, thumbnailKey, source };
      const effectId = await ctx.db.insert("effects", {
        ...metadata, kind, authorId: "author", authorName: "Author", visibility, latestVersion: 1, createdAt: now, updatedAt: now,
        searchText: `${name} Author`,
        ...(visibility === "public" ? {
          releasedCatalog: metadata, publishedVersion: 1, publishedAt: now, legacyReleasedThrough: 1,
          publicCategory: category, publicSearchText: `${name} Author`,
        } : {}),
      });
      await ctx.db.insert("effectVersions", { effectId, version: 1, createdAt: now, ...definition });
      return effectId;
    });
  return { t, author, insert };
}

const firstPage = { cursor: null, numItems: 24 };

for (const [path, fields] of overLimit) {
  test(`create, remix and save reject ${path} above its limit`, async () => {
    const { t, author, insert } = await setup();
    const effectId = await insert(0, {}, "private");
    const message = `Invalid effect definition at ${path}`;
    await expect(author.mutation(api.effects.createEffect, { definition: { ...script, ...fields } })).rejects.toThrow(message);
    await expect(author.mutation(api.effects.createEffect, { definition: { ...script, source: { effectId, version: 1 }, ...fields } })).rejects.toThrow(message);
    await expect(author.mutation(api.effects.saveVersion, { effectId, definition: { ...script, ...fields } })).rejects.toThrow(message);
    await t.run(async (ctx) => {
      expect(await ctx.db.query("effects").collect()).toHaveLength(1);
      expect(await ctx.db.query("effectVersions").collect()).toHaveLength(1);
    });
  });
}

test("a rejected definition carries a message the editor can show", async () => {
  const { author } = await setup();
  await expect(author.mutation(api.effects.createEffect, { definition: { ...script, thumbnailUrl: url(501) } }))
    .rejects.toMatchObject({ data: { message: expect.stringContaining("Thumbnail address is too long") } });
});

test("create, remix, save and publish accept values at their limits", async () => {
  const { t, author } = await setup();
  const { effectId } = await author.mutation(api.effects.createEffect, { definition: { ...script, ...atLimit } });
  await author.mutation(api.effects.createEffect, { definition: { ...script, ...atLimit, source: { effectId, version: 1 } } });
  await author.mutation(api.effects.saveVersion, { effectId, definition: { ...script, ...atLimit } });
  await author.mutation(api.effects.publishEffect, { effectId, version: 2 });
  expect(await t.query(api.effects.getEffect, { effectId })).toMatchObject(atLimit);
  expect((await t.query(api.effects.browse, { paginationOpts: firstPage })).page[0]).toMatchObject(atLimit);
  expect(effectDefinitionSchema.safeParse({ ...script, source: { effectId: "e".repeat(200), version: 1 } }).success).toBe(true);
});

test("bundled starters satisfy the definition limits", () => {
  for (const starter of EFFECT_STARTERS) expect(effectDefinitionSchema.safeParse(starter).success).toBe(true);
});

for (const releases of ["true", undefined]) {
  test(`catalog queries leave out stored values above the limits (version releases ${releases ? "on" : "off"})`, async () => {
    if (releases === undefined) delete process.env.EFFECT_VERSION_RELEASES_ENABLED;
    const { t, author, insert } = await setup();
    const effectId = await insert(0, oversized);
    const lists = {
      listPublic: (await t.query(api.effects.listPublic, { paginationOpts: firstPage })).page,
      listMine: await author.query(api.effects.listMine, {}),
      getEffect: [await t.query(api.effects.getEffect, { effectId })],
      getOwnEffect: [await author.query(api.effects.getEffect, { effectId })],
      ...Object.fromEntries(await Promise.all([
        {}, { sort: "name" as const }, { category: "Magic" as const }, { category: "Magic" as const, sort: "name" as const }, { search: "Stored" },
      ].flatMap((args) => [false, true].map(async (mine) =>
        [JSON.stringify({ ...args, mine }), (await author.query(api.effects.browse, { ...args, mine, paginationOpts: firstPage })).page] as const)))),
    };
    for (const [name, page] of Object.entries(lists)) {
      expect(page, name).toHaveLength(1);
      expect(page[0], name).toMatchObject({ _id: effectId, name: "Stored 000", category: "Magic", authorName: "Author", latestVersion: 1 });
      expect(JSON.stringify(page).length, name).toBeLessThan(2_000);
      expect(page[0], name).not.toHaveProperty("releasedCatalog");
    }
  });
}

test("a stored effect with oversized values can be opened, edited, released and deleted", async () => {
  const { t, author, insert } = await setup();
  const effectId = await insert(0, oversized);
  const opened = await author.query(api.effects.getVersion, { effectId, version: 1 });
  expect(opened).toMatchObject({ name: "Stored 000", script: script.script! });
  expect(JSON.stringify(opened).length).toBeLessThan(10_000);
  for (const field of Object.keys(oversized)) expect(opened).not.toHaveProperty(field);
  const opens = await author.query(api.effects.getVersions, { refs: [{ effectId, version: 1 }] });
  expect(JSON.stringify(opens)).toBe(JSON.stringify([opened]));
  await author.mutation(api.effects.saveVersion, { effectId, definition: { ...versionDocToDefinition(opened!), name: "Edited" } });
  await author.mutation(api.effects.publishEffect, { effectId, version: 2 });
  await t.run(async (ctx) => {
    const effect = (await ctx.db.get(effectId))!;
    const saved = (await ctx.db.query("effectVersions").collect()).find((row) => row.version === 2)!;
    expect(effect.name).toBe("Edited");
    expect(JSON.stringify([effect, saved]).length).toBeLessThan(10_000);
  });
  await author.mutation(api.effects.unpublishEffect, { effectId });
  await author.mutation(api.effects.deleteEffect, { effectId });
  expect(await author.query(api.effects.getEffect, { effectId })).toBeNull();
});

test("releasing an older stored version does not copy oversized values into the catalog", async () => {
  const { t, author, insert } = await setup();
  const effectId = await insert(0, oversized, "private");
  await author.mutation(api.effects.publishEffect, { effectId, version: 1 });
  const released = await t.run(async (ctx) => (await ctx.db.get(effectId))!.releasedCatalog);
  expect(released).toMatchObject({ name: "Stored 000" });
  expect(JSON.stringify(released).length).toBeLessThan(2_000);
});

test("saving a shader does not carry oversized values over from the stored effect", async () => {
  const { t, author, insert } = await setup();
  const effectId = await insert(0, { ...EFFECT_STARTERS[0], ...oversized }, "private");
  await author.mutation(api.effects.saveVersion, { effectId, definition: EFFECT_STARTERS[0] });
  const saved = await t.run(async (ctx) => [await ctx.db.get(effectId), (await ctx.db.query("effectVersions").collect()).find((row) => row.version === 2)]);
  expect(saved[1]).toBeDefined();
  expect(JSON.stringify(saved).length).toBeLessThan(20_000);
});

test("stored versions with oversized values still convert to a valid definition", () => {
  const definition = versionDocToDefinition({ ...script, ...oversized });
  expect(effectDefinitionSchema.safeParse(definition).success).toBe(true);
  expect(versionDocToDefinition({ ...script, ...atLimit })).toMatchObject(atLimit);
});

test("a recovered draft drops oversized optional values and stays savable", () => {
  const { source, thumbnailUrl, thumbnailKey } = oversized;
  const recovered = recoveryDraftSchema.parse({ ...newEffectDraft(), name: "Recovered", source, thumbnailUrl, thumbnailKey });
  expect(recovered.name).toBe("Recovered");
  expect(effectDefinitionSchema.safeParse(toDefinition(recovered)).success).toBe(true);
});

/** Follows the splits that usePaginatedQuery performs and returns every row in order. */
async function readAll(load: (opts: { numItems: number; cursor: string | null; endCursor?: string }) => Promise<{
  page: { _id: Id<"effects"> }[]; isDone: boolean; continueCursor: string; splitCursor?: string | null; pageStatus?: string | null;
}>, numItems: number) {
  const ids: string[] = [];
  let largestResponse = 0;
  let splits = 0;
  const visit = async (cursor: string | null, endCursor?: string): Promise<{ isDone: boolean; continueCursor: string }> => {
    const result = await load({ numItems, cursor, ...(endCursor ? { endCursor } : {}) });
    largestResponse = Math.max(largestResponse, JSON.stringify(result).length);
    if (result.pageStatus === "SplitRequired") {
      splits += 1;
      expect(result.splitCursor).toBeTruthy();
      await visit(cursor, result.splitCursor!);
      await visit(result.splitCursor!, result.continueCursor);
    } else ids.push(...result.page.map((effect) => effect._id));
    return result;
  };
  for (let cursor: string | null = null; ;) {
    const { isDone, continueCursor } = await visit(cursor);
    if (isDone) return { ids, largestResponse, splits };
    cursor = continueCursor;
  }
}

test("a page of oversized stored rows is bounded and pagination still reaches every effect", async () => {
  const { t, insert } = await setup();
  const ids: string[] = [];
  for (let i = 0; i < 30; i++) ids.push(await insert(i, oversized));
  for (const load of [
    (paginationOpts: { numItems: number; cursor: string | null; endCursor?: string }) => t.query(api.effects.browse, { paginationOpts }),
    (paginationOpts: { numItems: number; cursor: string | null; endCursor?: string }) => t.query(api.effects.listPublic, { paginationOpts }),
  ]) {
    const all = await readAll(load, 24);
    expect(all.ids).toEqual(ids.toReversed());
    expect(all.largestResponse).toBeLessThan(50_000);
    expect(all.splits).toBeGreaterThan(0);
  }
}, 30_000);

test("catalog pages are limited to 100 effects and keep working cursors", async () => {
  const { t, author, insert } = await setup();
  const ids: string[] = [];
  for (let i = 0; i < 230; i++) ids.push(await insert(i));
  const newestFirst = ids.toReversed();
  for (const load of [
    (paginationOpts: { numItems: number; cursor: string | null }) => t.query(api.effects.browse, { paginationOpts }),
    (paginationOpts: { numItems: number; cursor: string | null }) => t.query(api.effects.browse, { search: "Stored", paginationOpts }),
    (paginationOpts: { numItems: number; cursor: string | null }) => author.query(api.effects.browse, { mine: true, paginationOpts }),
    (paginationOpts: { numItems: number; cursor: string | null }) => t.query(api.effects.listPublic, { paginationOpts }),
  ]) {
    const first = await load({ cursor: null, numItems: 100_000 });
    expect(first.page).toHaveLength(100);
    expect(first.isDone).toBe(false);
    const second = await load({ cursor: first.continueCursor, numItems: 100_000 });
    const third = await load({ cursor: second.continueCursor, numItems: 100_000 });
    expect(third.isDone).toBe(true);
    expect(new Set([...first.page, ...second.page, ...third.page].map((effect) => effect._id)).size).toBe(230);
  }
  // Smaller pages are kept; the same limits apply when a request sets read limits or an end cursor.
  expect((await t.query(api.effects.browse, { paginationOpts: firstPage })).page.map((effect) => effect._id)).toEqual(newestFirst.slice(0, 24) as Id<"effects">[]);
  const wide = await t.query(api.effects.browse, {
    paginationOpts: { cursor: null, endCursor: "_end_cursor", numItems: 1, maximumRowsRead: 100_000, maximumBytesRead: 100_000_000 },
  });
  expect(wide.page).toHaveLength(200);
  expect(wide.pageStatus).toBe("SplitRequired");
  // A request may ask for less than the limits.
  for (const stricter of [{ maximumRowsRead: 10 }, { maximumBytesRead: 2_000 }]) {
    const { page } = await t.query(api.effects.browse, { paginationOpts: { ...firstPage, endCursor: "_end_cursor", ...stricter } });
    expect(page.length).toBeGreaterThan(0);
    expect(page.length).toBeLessThanOrEqual(10);
  }
}, 30_000);
