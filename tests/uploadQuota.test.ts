import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { createHmac } from "node:crypto";
import { convexTest } from "convex-test";
import { internal } from "../convex/_generated/api";
import schema from "../convex/schema";
import { registerRateLimiter } from "./helpers/rateLimiter";

const modules = {
  "../convex/_generated/server.ts": () => import("../convex/_generated/server"),
  "../convex/http.ts": () => import("../convex/http"),
  "../convex/uploadthingActions.ts": () => import("../convex/uploadthingActions"),
  "../convex/uploads.ts": () => import("../convex/uploads"),
};
const MB = 1024 * 1024;
const LIMIT = 500 * MB;
const HOUR = 3_600_000;
// Synthetic test credential; no provider or network access is used.
const apiKey = "sk_upload_quota_test_only";
const previousToken = process.env.UPLOADTHING_TOKEN;
let issued: Array<Record<string, unknown>>;
let deleteSucceeds = true;
let now = 0;
const realFetch = globalThis.fetch;
let clock: ReturnType<typeof spyOn>;

beforeEach(() => {
  process.env.UPLOADTHING_TOKEN = Buffer.from(JSON.stringify({ apiKey, appId: "testapp", regions: ["test"] })).toString("base64");
  issued = [];
  deleteSucceeds = true;
  now = Date.now();
  clock = spyOn(Date, "now").mockImplementation(() => now);
  // convex-test exposes fetch through an accessor, which spyOn cannot restore; assign instead.
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const req = new Request(input, init);
    if (req.url.endsWith("/route-metadata")) issued.push((await req.json() as { metadata: Record<string, unknown> }).metadata);
    if (req.url.endsWith("/deleteFiles")) return Response.json({ success: deleteSucceeds, deletedCount: 1 });
    return Response.json({ ok: true });
  }) as typeof fetch;
});
afterEach(() => {
  globalThis.fetch = realFetch;
  clock.mockRestore();
  if (previousToken === undefined) delete process.env.UPLOADTHING_TOKEN;
  else process.env.UPLOADTHING_TOKEN = previousToken;
});

async function setup() {
  const t = convexTest(schema, modules);
  await registerRateLimiter(t);
  const account = (subject: string) => t.withIdentity({ subject });
  const request = (subject: string, size: number, count = 1, file = { name: "map.png", type: "image/png" }) => account(subject).fetch("/api/uploadthing?slug=imageUploader&actionType=upload", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ files: Array.from({ length: count }, () => ({ ...file, size })), input: null }),
  });
  const complete = (metadata: Record<string, unknown>, key: string, size: number) => {
    const url = `https://files.invalid/${key}`;
    const body = JSON.stringify({
      status: "uploaded", metadata, origin: "https://provider.invalid",
      file: { name: "map.png", type: "image/png", customId: null, fileHash: "hash", key, size, url, appUrl: url, ufsUrl: url },
    });
    return t.fetch("/api/uploadthing?slug=imageUploader", {
      method: "POST", body, headers: {
        "Content-Type": "application/json", "uploadthing-hook": "callback",
        "x-uploadthing-signature": "hmac-sha256=" + createHmac("sha256", apiKey).update(body).digest("hex"),
      },
    });
  };
  const remove = (subject: string, key: string) => account(subject).fetch("/api/uploadthing/delete", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ key }),
  });
  /** Record an already completed file without spending the upload rate limit. */
  const store = (ownerId: string, key: string, size: number) =>
    t.mutation(internal.uploads.recordCompleted, { ownerId, key, size, url: `https://files.invalid/${key}` });
  const usage = (ownerId: string) => t.run((ctx) => ctx.db.query("uploadUsage").withIndex("by_ownerId", (q) => q.eq("ownerId", ownerId)).unique());
  return { t, request, complete, remove, store, usage };
}

test("an upload reserves its size, then completion records the verified size once", async () => {
  const { t, request, complete, usage } = await setup();
  expect((await request("alice", 10 * MB)).status).toBe(200);
  expect(await usage("alice")).toMatchObject({ usedBytes: 0, reservations: [{ bytes: 10 * MB }] });
  expect(issued[0].ownerId).toBe("alice");

  for (let i = 0; i < 3; i++) expect((await complete(issued[0], "map-key", 9 * MB)).status).toBe(200);
  expect(await usage("alice")).toMatchObject({ usedBytes: 9 * MB, reservations: [] });
  const files = await t.run((ctx) => ctx.db.query("uploadedFiles").collect());
  expect(files).toHaveLength(1);
  expect(files[0]).toMatchObject({ key: "map-key", ownerId: "alice", size: 9 * MB });
});

test("a full account gets a clear message and no upload URL, while other accounts still upload", async () => {
  const { request, store } = await setup();
  await store("alice", "existing", LIMIT - 10 * MB);
  const blocked = await request("alice", 10 * MB + 1);
  expect(blocked.status).toBe(403);
  expect((await blocked.json()).message).toBe("Your 500 MB image storage is full. Delete token images you no longer need, or ask us for help through Feedback.");
  expect(issued).toHaveLength(0);
  expect((await request("alice", 10 * MB)).status).toBe(200);
  expect((await request("bob", 10 * MB)).status).toBe(200);
});

test("simultaneous requests cannot reserve more than the remaining storage", async () => {
  const { request, store, usage } = await setup();
  await store("alice", "existing", LIMIT - 40 * MB);
  const statuses = (await Promise.all(Array.from({ length: 10 }, () => request("alice", 16 * MB)))).map((r) => r.status);
  expect(statuses.filter((status) => status === 200)).toHaveLength(2);
  expect(issued).toHaveLength(2);
  expect((await usage("alice"))!.reservations).toHaveLength(2);
});

test("abandoned uploads stop counting after they expire, and a late completion is still recorded", async () => {
  const { request, complete, store, usage } = await setup();
  await store("alice", "existing", LIMIT - 16 * MB);
  expect((await request("alice", 16 * MB)).status).toBe(200);
  // The upload URL itself is valid for an hour, so the reservation must outlive it.
  now += HOUR;
  expect((await request("alice", 16 * MB)).status).toBe(403);
  now += HOUR;
  expect((await request("alice", 16 * MB)).status).toBe(200);
  expect((await usage("alice"))!.reservations).toHaveLength(1);

  await complete(issued[0], "late", 16 * MB);
  expect(await usage("alice")).toMatchObject({ usedBytes: LIMIT, reservations: [{ bytes: 16 * MB }] });
});

test("deleting a file releases its storage exactly once", async () => {
  const { request, complete, remove, store, usage } = await setup();
  await store("alice", "large", LIMIT - MB);
  await request("alice", MB);
  await complete(issued[0], "small", MB);
  expect((await request("alice", MB)).status).toBe(403);

  deleteSucceeds = false;
  expect((await remove("alice", "small")).status).toBe(500);
  expect((await remove("bob", "small")).status).toBe(404);
  expect((await usage("alice"))!.usedBytes).toBe(LIMIT);
  deleteSucceeds = true;
  for (let i = 0; i < 2; i++) expect((await remove("alice", "small")).status).toBe(200);
  expect((await usage("alice"))!.usedBytes).toBe(LIMIT - MB);
  // A repeated completion callback does not charge for the deleted file again.
  await complete(issued[0], "small", MB);
  expect((await usage("alice"))!.usedBytes).toBe(LIMIT - MB);
  expect((await request("alice", MB)).status).toBe(200);
});

test("files recorded before sizes were stored count as zero", async () => {
  const { t, request, complete, remove, usage } = await setup();
  await t.run((ctx) => ctx.db.insert("uploadedFiles", { key: "old", ownerId: "alice", url: "https://files.invalid/old" }));
  // A callback for an upload that started before reservations existed.
  await complete({ ownerId: "alice" }, "in-flight", 2 * MB);
  await complete({ ownerId: "alice" }, "old", 5 * MB);
  expect(await usage("alice")).toMatchObject({ usedBytes: 2 * MB, reservations: [] });
  expect((await remove("alice", "old")).status).toBe(200);
  expect((await usage("alice"))!.usedBytes).toBe(2 * MB);
  expect((await request("alice", MB)).status).toBe(200);
});

test("requests that can never succeed reserve nothing", async () => {
  const { request, usage } = await setup();
  for (const [size, count] of [[0, 1], [-1, 1], [1.5, 1], [17 * MB, 1], [MB, 2]]) {
    expect((await request("alice", size, count)).status).toBe(400);
  }
  expect(await usage("alice")).toBeNull();
  expect(issued).toHaveLength(0);
});

test("uploads refused after the storage check release their reservation", async () => {
  const { request, usage } = await setup();
  expect((await request("alice", MB)).status).toBe(200);
  const active = (await usage("alice"))!.reservations;
  expect(active).toHaveLength(1);
  const refusedFiles = [
    { name: "rules.pdf", type: "application/pdf" },
    { name: "intro.mp4", type: "video/mp4" },
    { name: "map.unknown", type: "" },
  ];
  for (const file of refusedFiles) {
    expect((await request("alice", 16 * MB, 1, file)).status).toBe(400);
    expect((await usage("alice"))!.reservations).toEqual(active);
  }
  const token = process.env.UPLOADTHING_TOKEN;
  for (const broken of [undefined, "not-a-token"]) {
    if (broken === undefined) delete process.env.UPLOADTHING_TOKEN;
    else process.env.UPLOADTHING_TOKEN = broken;
    expect((await request("alice", 16 * MB)).status).toBe(500);
    expect((await usage("alice"))!.reservations).toEqual(active);
  }
  process.env.UPLOADTHING_TOKEN = token;
  expect(issued).toHaveLength(1);
});

test("a refused upload keeps its response when the reservation cannot be given back", async () => {
  const { request, usage } = await setup();
  const { releaseReservation } = await import("../convex/uploads");
  const release = spyOn(releaseReservation as unknown as { _handler: () => Promise<null> }, "_handler").mockRejectedValue(new Error("unavailable"));
  const log = spyOn(console, "error").mockImplementation(() => {});
  try {
    const refused = await request("alice", MB, 1, { name: "rules.pdf", type: "application/pdf" });
    expect(release).toHaveBeenCalledTimes(1);
    expect(refused.status).toBe(400);
    expect((await refused.json()).message).toContain("InvalidFileType");
  } finally {
    release.mockRestore();
    log.mockRestore();
  }
  now += 2 * HOUR;
  await request("alice", MB);
  expect((await usage("alice"))!.reservations).toHaveLength(1);
});

test("refused uploads never use up an account's storage", async () => {
  const { request, store } = await setup();
  await store("alice", "existing", LIMIT - 16 * MB);
  for (let i = 0; i < 5; i++) {
    expect((await request("alice", 16 * MB, 1, { name: "rules.pdf", type: "application/pdf" })).status).toBe(400);
  }
  expect((await request("alice", 16 * MB)).status).toBe(200);
});
