import { afterEach, beforeEach, expect, setSystemTime, test } from "bun:test";
import { createHmac } from "node:crypto";
import { convexTest } from "convex-test";
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { api, internal } from "../convex/_generated/api";
import schema from "../convex/schema";
import { mapTileGrid, MAX_TILE_FILES } from "../shared/mapTiles";
import { registerRateLimiter } from "./helpers/rateLimiter";

const modules = {
  "../convex/_generated/server.ts": () => import("../convex/_generated/server"),
  "../convex/http.ts": () => import("../convex/http"),
  "../convex/mapTiles.ts": () => import("../convex/mapTiles"),
  "../convex/uploads.ts": () => import("../convex/uploads"),
  "../convex/uploadthingActions.ts": () => import("../convex/uploadthingActions"),
};
// Synthetic test credential; no provider or network access is used.
const apiKey = "sk_map_tiles_test_only";
const saved = { UPLOADTHING_TOKEN: process.env.UPLOADTHING_TOKEN, MAP_TILES: process.env.MAP_TILES };
const realFetch = globalThis.fetch;
const SIZE = { width: 4608, height: 600 };
const FILES = 9 * 2 + 1;
let issued: Record<string, unknown>[];
let deleted: string[][];
let deleteSucceeds: boolean;

beforeEach(() => {
  process.env.UPLOADTHING_TOKEN = Buffer.from(JSON.stringify({ apiKey, appId: "testapp", regions: ["test"] })).toString("base64");
  process.env.MAP_TILES = "true";
  issued = [];
  deleted = [];
  deleteSucceeds = true;
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const req = new Request(input, init);
    if (req.url.endsWith("/route-metadata")) issued.push((await req.json() as { metadata: Record<string, unknown> }).metadata);
    if (req.url.endsWith("/deleteFiles")) {
      if (deleteSucceeds) deleted.push((await req.json() as { fileKeys: string[] }).fileKeys);
      return Response.json({ success: deleteSucceeds, deletedCount: 1 });
    }
    return Response.json({ ok: true });
  }) as typeof fetch;
});
afterEach(() => {
  globalThis.fetch = realFetch;
  setSystemTime();
  for (const [name, value] of Object.entries(saved)) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
});

async function setup() {
  const t = convexTest(schema, modules);
  await registerRateLimiter(t);
  const sceneId = await t.run((ctx) => ctx.db.insert("scenes", {
    creatorId: "dm", name: "Large", mapUrl: "map", lights: [], mirrors: [], presets: [], updatedAt: 1,
    players: [{ id: "p", clerkUserId: "player", playerName: "P", characterName: "C", tokenInstanceIds: [] }],
  }));
  const as = (subject: string) => t.withIdentity({ subject });
  const request = (subject: string, { count = FILES, size = 1000, name = (i: number) => `${i}.webp`, input = { sceneId, uploadId: "tab", ...SIZE } as unknown } = {}) =>
    as(subject).fetch("/api/uploadthing?slug=mapTileUploader&actionType=upload", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ files: Array.from({ length: count }, (_, i) => ({ name: name(i), type: "image/webp", size })), input }),
    });
  const complete = (index: number, key = `key-${index}`, metadata = issued.at(-1)!) => {
    const url = `https://files.invalid/f/${key}`;
    const body = JSON.stringify({
      status: "uploaded", metadata, origin: "https://provider.invalid",
      file: { name: `${index}.webp`, type: "image/webp", customId: null, fileHash: "hash", key, size: 900, url, appUrl: url, ufsUrl: url },
    });
    return t.fetch("/api/uploadthing?slug=mapTileUploader", {
      method: "POST", body, headers: {
        "Content-Type": "application/json", "uploadthing-hook": "callback",
        "x-uploadthing-signature": "hmac-sha256=" + createHmac("sha256", apiKey).update(body).digest("hex"),
      },
    });
  };
  const usage = () => t.run((ctx) => ctx.db.query("uploadUsage").first());
  const sets = () => t.run((ctx) => ctx.db.query("mapTiles").collect());
  const files = () => t.run((ctx) => ctx.db.query("mapTileFiles").collect());
  const scheduled = async (name: string) => (await t.run((ctx) => ctx.db.system.query("_scheduled_functions").collect()))
    .filter((job) => job.name.includes(name));
  const finish = (subject: string, uploadId = "tab") => as(subject).mutation(api.mapTiles.finish, { sceneId, uploadId });
  const discard = (subject: string, uploadId = "tab") => as(subject).mutation(api.mapTiles.discard, { sceneId, uploadId });
  /** Runs the newest scheduled look at a set, as if its time had come. */
  const check = async () => {
    const { args, scheduledTime } = (await scheduled("mapTiles:check")).at(-1)!;
    setSystemTime(scheduledTime);
    await t.mutation(internal.mapTiles.check, args[0]);
  };
  const get = (subject: string) => as(subject).query(api.mapTiles.get, { sceneId });
  return { t, sceneId, request, complete, finish, discard, check, usage, sets, files, scheduled, get };
}

test("only maps longer than 4096 px get tiles, which cover the whole map", () => {
  for (const [width, height] of [[4096, 4096], [100, 100], [16385, 100], [0, 5000], [5000.5, 100], [Number.NaN, 5000]]) {
    expect(mapTileGrid(width, height)).toBeNull();
  }
  expect(mapTileGrid(4097, 513)).toEqual({ levels: [{ width: 4097, height: 513, columns: 9, rows: 2, firstFile: 1 }], fileCount: 19 });
  // Half the size follows while that is clearly more than the overview.
  expect(mapTileGrid(8192, 5461)).toEqual({ fileCount: 1 + 16 * 11 + 8 * 6, levels: [
    { width: 8192, height: 5461, columns: 16, rows: 11, firstFile: 1 },
    { width: 4096, height: 2731, columns: 8, rows: 6, firstFile: 177 },
  ] });
  expect(mapTileGrid(16384, 1)?.levels.map(({ height }) => height)).toEqual([1, 1, 1]);
  // Larger maps keep the original.
  expect(mapTileGrid(8192, 8192)?.fileCount).toBe(MAX_TILE_FILES);
  expect(mapTileGrid(16384, 1200)?.fileCount).toBe(137);
  for (const [width, height] of [[8193, 8192], [8192, 8193], [16384, 16384]]) expect(mapTileGrid(width, height)).toBeNull();
});

test("finished tiles count once toward storage, and only people in the scene can read them", async () => {
  const { t, sceneId, request, complete, finish, discard, usage, files, get } = await setup();
  expect(await get("dm")).toBe("missing");
  expect((await request("dm")).status).toBe(200);
  expect(await usage()).toMatchObject({ usedBytes: 0, reservations: [{ bytes: FILES * 1000 }] });
  // Out of order, with a repeated callback, and unseen until all of it is there.
  for (let i = FILES - 1; i >= 0; i--) expect((await complete(i)).status).toBe(200);
  await complete(3);
  expect(await get("dm")).toBeNull();

  await expect(finish("player")).rejects.toThrow("no map tiles");
  await finish("dm");
  expect(await usage()).toMatchObject({ usedBytes: FILES * 900, reservations: [] });
  expect(await files()).toEqual([]);
  const tiles = { ...SIZE, baseUrl: "https://files.invalid/f/", keys: Array.from({ length: FILES }, (_, i) => `key-${i}`) };
  expect(await get("dm")).toEqual(tiles);
  expect(await get("player")).toEqual(tiles);
  expect(await get("stranger")).toBeNull();
  expect(await t.query(api.mapTiles.get, { sceneId })).toBeNull();

  // Late: a repeat of a stored file changes nothing, and its set can no longer be discarded or replaced.
  await complete(3);
  await discard("dm");
  expect((await request("dm")).status).toBe(403);
  expect(await get("player")).toEqual(tiles);
  expect(await usage()).toMatchObject({ usedBytes: FILES * 900, reservations: [] });
  expect(deleted).toEqual([]);
});

test("only the creator can upload, and only the exact tiles of a large map", async () => {
  const { sceneId, request, usage, sets } = await setup();
  expect((await request("player")).status).toBe(403);
  expect((await request("dm", { input: { sceneId: "not-a-scene", uploadId: "tab", ...SIZE } })).status).toBe(403);
  for (const wrong of [
    { count: FILES - 1 }, { count: FILES + 1 }, { name: () => "0.webp" }, { size: 0 },
    { input: { sceneId, uploadId: "tab", width: 4096, height: 4096 } }, { input: { sceneId, uploadId: "tab" } }, { input: { sceneId, ...SIZE } },
  ]) expect((await request("dm", wrong)).status).toBe(400);
  // 19 files of 4 MB are more than a map's tiles may take together.
  expect((await request("dm", { size: 4 * 1024 * 1024 })).status).toBe(403);
  expect(issued).toEqual([]);
  expect(await sets()).toEqual([]);
  expect(await usage()).toBeNull();
});

test("a full account gets no tiles, and a second tab cannot start while the first uploads", async () => {
  const { t, request, usage } = await setup();
  await t.mutation(internal.uploads.recordCompleted, { ownerId: "dm", key: "maps", url: "x", size: 500 * 1024 * 1024 - 10_000 });
  expect((await request("dm")).status).toBe(403);
  await t.mutation(internal.uploads.recordDeleted, { key: "maps" });
  const statuses = await Promise.all([request("dm"), request("dm")].map(async (response) => (await response).status));
  expect(statuses.sort()).toEqual([200, 403]);
  expect((await usage())!.reservations).toHaveLength(1);
});

test("a partial upload is never shown, and its files are deleted even when the provider fails at first", async () => {
  const { t, request, complete, finish, discard, usage, sets, files, scheduled, get } = await setup();
  await request("dm");
  for (const i of [0, 1, 2]) await complete(i);
  await finish("dm");
  expect(await get("dm")).toBeNull();
  await discard("dm");
  const [{ _id: setId }] = await sets();
  expect(await scheduled("deleteMapTiles")).toHaveLength(1);
  // One more was on its way.
  await complete(3);

  deleteSucceeds = false;
  await t.action(internal.uploadthingActions.deleteMapTiles, { setId });
  expect(await files()).toHaveLength(4);
  expect((await scheduled("deleteMapTiles")).at(-1)!.args).toEqual([{ setId, attempt: 2 }]);
  deleteSucceeds = true;
  await t.action(internal.uploadthingActions.deleteMapTiles, { setId, attempt: 2 });
  expect(deleted).toEqual([["key-0", "key-1", "key-2", "key-3"]]);
  expect([await sets(), await files()]).toEqual([[], []]);
  expect(await usage()).toMatchObject({ usedBytes: 0, reservations: [] });

  // A file later than that is deleted by itself, and the scene can try again.
  await complete(4);
  expect((await scheduled("deleteMapTileFile")).at(-1)!.args).toEqual([{ key: "key-4" }]);
  await new Promise((done) => setTimeout(done));
  await t.finishInProgressScheduledFunctions();
  expect(deleted.at(-1)).toEqual(["key-4"]);
  expect(await get("dm")).toBe("missing");
  expect((await request("dm")).status).toBe(200);
});

test("a set whose files cannot be deleted does not stop the scene from getting tiles", async () => {
  const { t, request, complete, finish, discard, sets, get } = await setup();
  await request("dm");
  await complete(0, "old-0");
  await discard("dm");
  const [{ _id: oldId }] = await sets();
  deleteSucceeds = false;
  await t.action(internal.uploadthingActions.deleteMapTiles, { setId: oldId, attempt: 24 });
  expect((await sets()).map(({ status }) => status)).toEqual(["discarded"]);

  expect(await get("dm")).toBe("missing");
  expect(await get("player")).toBeNull();
  expect((await request("dm")).status).toBe(200);
  expect(await get("dm")).toBeNull();
  for (let i = 0; i < FILES; i++) await complete(i);
  // The old set's cleanup leaves the new one alone.
  deleteSucceeds = true;
  await t.action(internal.uploadthingActions.deleteMapTiles, { setId: oldId });
  expect(deleted).toEqual([["old-0"]]);
  await finish("dm");
  expect(await get("player")).toMatchObject(SIZE);
});

test("callbacks that arrive after the browser is done still finish the tiles", async () => {
  const { request, complete, finish, check, usage, scheduled, get } = await setup();
  await request("dm");
  for (let i = 0; i < FILES - 2; i++) await complete(i);
  await finish("dm");
  await finish("dm");
  // One from the start of the upload, and one from the first call.
  expect(await scheduled("mapTiles:check")).toHaveLength(2);
  const waits = [];
  for (const late of [FILES - 1, FILES - 2]) {
    expect(await get("dm")).toBeNull();
    await check();
    waits.push((await scheduled("mapTiles:check")).at(-1)!.args[0].delay);
    await complete(late);
  }
  expect(waits).toEqual([8000, 16_000]);
  await check();
  expect(await get("player")).toMatchObject(SIZE);
  expect(await usage()).toMatchObject({ usedBytes: FILES * 900, reservations: [] });
  expect(await scheduled("deleteMapTiles")).toEqual([]);
});

test("a tab closed halfway frees its scene 5 minutes after its last file, and cannot touch the next tab's tiles", async () => {
  const { t, request, complete, finish, discard, check, sets, get } = await setup();
  const start = Date.now();
  setSystemTime(start);
  await request("dm");
  const closed = issued.at(-1);
  setSystemTime(start + 4 * 60_000);
  await complete(0);
  // Slow, but not stopped.
  await check();
  expect((await sets())[0].status).toBe("uploading");
  expect((await request("dm")).status).toBe(403);
  await check();
  expect(Date.now() - start).toBeLessThanOrEqual(10 * 60_000 + 100);
  const [{ _id: setId, status }] = await sets();
  expect(status).toBe("discarded");

  const next = await request("dm", { input: { sceneId: (await sets())[0].sceneId, uploadId: "next tab", ...SIZE } });
  expect(next.status).toBe(200);
  await complete(1, "old-1", closed);
  await expect(finish("dm")).rejects.toThrow("no map tiles");
  await discard("dm");
  await t.action(internal.uploadthingActions.deleteMapTiles, { setId });
  expect(deleted).toEqual([["key-0", "old-1"]]);
  for (let i = 0; i < FILES; i++) await complete(i, `new-${i}`);
  await finish("dm", "next tab");
  expect(await get("player")).toMatchObject(SIZE);

  // Whatever is still scheduled leaves a finished set alone.
  const [{ _id: ready }] = await sets();
  await check();
  await t.mutation(internal.mapTiles.expire, { setId: ready });
  await t.action(internal.uploadthingActions.deleteMapTiles, { setId: ready });
  expect((await sets())[0].status).toBe("ready");
  expect(deleted).toHaveLength(1);
});

test("a tab closed after its last file still gives the scene its tiles", async () => {
  const { request, complete, check, get } = await setup();
  await request("dm");
  for (let i = 0; i < FILES; i++) await complete(i);
  await check();
  expect(await get("player")).toMatchObject(SIZE);
});

test("while the switch is off nothing is made or shown, and finished tiles come back with it", async () => {
  const { request, complete, finish, get } = await setup();
  await request("dm");
  for (let i = 0; i < FILES; i++) await complete(i);
  await finish("dm");
  for (const value of [undefined, "false"]) {
    if (value === undefined) delete process.env.MAP_TILES;
    else process.env.MAP_TILES = value;
    expect(await get("dm")).toBeNull();
    expect((await request("dm")).status).toBe(403);
  }
  process.env.MAP_TILES = "true";
  expect(await get("player")).toMatchObject(SIZE);
});

for (const fixture of ["mapTileLayer", "cutMapTiles", "mapTilePage"]) {
  test(`${fixture} in a separate process`, () => {
    const result = spawnSync(process.execPath, ["--tsconfig-override", "tsconfig.app.json", resolve(`tests/fixtures/${fixture}.ts`)], { encoding: "utf8" });
    expect(result.stderr).toBe("");
    expect(result.stdout).toContain("verified");
  });
}
