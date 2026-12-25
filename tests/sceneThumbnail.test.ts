import { expect, spyOn, test } from "bun:test";
import { convexTest } from "convex-test";
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { api } from "../convex/_generated/api";
import schema from "../convex/schema";
import { scenePicture } from "../src/pages/LibraryPage/helpers";
import { createThumbnail } from "../src/utils/compressImage";
import { registerRateLimiter } from "./helpers/rateLimiter";

const modules = {
  "../convex/_generated/server.ts": () => import("../convex/_generated/server"),
  "../convex/scenes.ts": () => import("../convex/scenes"),
};

test("only the creator can add a missing thumbnail, once, without touching the scene or the player view", async () => {
  const t = convexTest(schema, modules);
  await registerRateLimiter(t);
  const dm = t.withIdentity({ subject: "dm" });
  const player = t.withIdentity({ subject: "player" });
  const id = await t.run((ctx) => ctx.db.insert("scenes", {
    creatorId: "dm", name: "Old scene", mapUrl: "map", lights: [], mirrors: [], presets: [], updatedAt: 1,
    players: [{ id: "p", clerkUserId: "player", playerName: "P", characterName: "C", tokenInstanceIds: [] }],
  }));
  await expect(t.mutation(api.scenes.setThumbnail, { id, thumbnailUrl: "x" })).rejects.toThrow("Not authenticated");
  await expect(player.mutation(api.scenes.setThumbnail, { id, thumbnailUrl: "x" })).rejects.toThrow("only the scene creator");
  await expect(dm.mutation(api.scenes.setThumbnail, { id, thumbnailUrl: "x".repeat(2049) })).rejects.toThrow("too long");
  const before = await t.run((ctx) => ctx.db.get(id));

  expect(await dm.mutation(api.scenes.setThumbnail, { id, thumbnailUrl: "small" })).toBe(true);
  expect(await dm.mutation(api.scenes.setThumbnail, { id, thumbnailUrl: "from another tab" })).toBe(false);
  expect(await t.run((ctx) => ctx.db.get(id))).toEqual({ ...before!, thumbnailUrl: "small" });
  expect((await dm.query(api.scenes.getByCreatorId, { creatorId: "dm" }))[0].thumbnailUrl).toBe("small");
  expect((await dm.query(api.scenes.getSummariesByCreatorId, { creatorId: "dm" }))[0].thumbnailUrl).toBe("small");
  expect(await player.query(api.scenes.getById, { id })).not.toHaveProperty("thumbnailUrl");

  const created = await dm.mutation(api.scenes.create, { creatorId: "dm", name: "New", mapUrl: "map", thumbnailUrl: "small" });
  expect(await dm.query(api.scenes.getById, { id: created })).toMatchObject({ thumbnailUrl: "small" });
});

test("a card shows the thumbnail, then the map if the thumbnail is gone, and never loops", () => {
  const shown = (scene: { mapUrl: string; thumbnailUrl?: string }) => {
    const { src, onError } = scenePicture(scene);
    const image = { src, getAttribute: () => image.src };
    const failOnce = () => { onError({ currentTarget: image } as never); return image.src; };
    return [src, failOnce(), failOnce()];
  };
  expect(shown({ mapUrl: "map", thumbnailUrl: "small" })).toEqual(["small", "map", "map"]);
  expect(shown({ mapUrl: "map" })).toEqual(["map", "map", "map"]);
});

test("thumbnails keep the map's shape, never enlarge it, and fall back to JPEG without a WebP encoder", async () => {
  const drawn: number[][] = [];
  let canEncodeWebp = true;
  const canvas = {
    width: 0, height: 0,
    getContext: () => ({ drawImage: (_image: unknown, _x: number, _y: number, ...size: number[]) => { drawn.push(size); } }),
    toBlob: (done: BlobCallback, type: string) => done(new Blob(["x"], { type: type === "image/webp" && !canEncodeWebp ? "image/png" : type })),
  };
  const fakes = { document: { createElement: () => canvas }, createImageBitmap: async (image: object) => ({ ...image, close() {} }) };
  const originals = Object.keys(fakes).map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)] as const);
  for (const [name, value] of Object.entries(fakes)) Object.defineProperty(globalThis, name, { configurable: true, value });
  try {
    const make = (width: number, height: number) => createThumbnail({ width, height } as ImageBitmap);
    expect((await make(4096, 2048))!.type).toBe("image/webp");
    await make(1000, 4000);
    await make(300, 200);
    expect(drawn).toEqual([[640, 320], [160, 640], [300, 200]]);
    canEncodeWebp = false;
    expect(await make(4096, 4096)).toMatchObject({ type: "image/jpeg", name: "thumbnail.jpeg" });
    const blocked = spyOn(canvas, "toBlob").mockImplementation(() => { throw new DOMException("Tainted", "SecurityError"); });
    await expect(make(10, 10)).rejects.toThrow("Tainted");
    blocked.mockRestore();
  } finally {
    for (const [name, original] of originals) {
      if (original) Object.defineProperty(globalThis, name, original);
      else Reflect.deleteProperty(globalThis, name);
    }
  }
});

test("a thumbnail never fails the map and is deleted when no scene uses it", () => {
  const fixture = resolve(import.meta.dir, "fixtures/sceneThumbnail.ts");
  const result = spawnSync(process.execPath, ["--tsconfig-override", "tsconfig.app.json", fixture], { encoding: "utf8" });
  expect(result.status, result.stderr).toBe(0);
  expect(result.stdout).toContain("scene thumbnails verified");
}, 30_000);
