import { mock } from "bun:test";
import assert from "node:assert/strict";
import type { Texture } from "pixi.js";
import type { Id } from "../../convex/_generated/dataModel";
import { createTestContainer } from "./reactDom";

// Separate process: the real upload hooks run against a fake UploadThing client and file server.
type Options = { onUploadBegin(name: string): void; onUploadError(error: Error): void };
const thumbnails: Array<{ land(): void; fail(): void }> = [];
const deleted: string[] = [];
const saved: string[] = [];
let mapUpload: "succeeds" | "fails" = "succeeds";
let saveAccepted = true;
let pageLoaded: () => void = () => {};

mock.module("@uploadthing/react", () => ({
  generateReactHelpers: () => ({
    useUploadThing: (_endpoint: string, options: Options) => ({
      isUploading: false,
      startUpload: async (files: File[]) => {
        options.onUploadBegin(files[0].name);
        if (mapUpload === "succeeds") return [{ key: "map", ufsUrl: "https://files.invalid/map" }];
        options.onUploadError(new Error("offline"));
      },
    }),
    uploadFiles: () => new Promise((resolve, reject) => {
      const key = `thumbnail-${thumbnails.length + 1}`;
      thumbnails.push({ land: () => resolve([{ key, ufsUrl: `https://files.invalid/${key}` }]), fail: () => reject(new Error("offline")) });
    }),
  }),
  generateUploadButton: () => () => null,
  generateUploadDropzone: () => () => null,
}));
mock.module("@clerk/react", () => ({ useAuth: () => ({ getToken: async () => "token" }) }));
mock.module("@posthog/react", () => ({ usePostHog: () => ({ capture() {} }) }));
mock.module("convex/react", () => ({
  useMutation: () => async (args: { id: string; thumbnailUrl: string }) => { saved.push(`${args.id} ${args.thumbnailUrl}`); return saveAccepted; },
}));
mock.module("../../src/lib/analytics", () => ({ ANALYTICS_EVENTS: {}, errorCategory: () => "test" }));
mock.module("../../src/lib/afterPageLoad", () => ({ afterPageLoad: (run: () => void) => { pageLoaded = run; return () => { pageLoaded = () => {}; }; } }));
mock.module("../../src/utils/compressImage", () => ({
  prepareImageUploads: async (files: File[]) => files,
  createThumbnail: async () => ({ file: new File(["small"], "thumbnail.webp", { type: "image/webp" }), mapWidth: 4096, mapHeight: 2048 }),
}));
globalThis.fetch = (async (_url: string, init: RequestInit) => {
  deleted.push(JSON.parse(init.body as string).key);
  return new Response();
}) as unknown as typeof fetch;

const container = createTestContainer("/");
const { act, createElement } = await import("react");
const { createRoot } = await import("react-dom/client");
const { useMapUpload } = await import("../../src/utils/uploadthing");
const { useThumbnailBackfill } = await import("../../src/components/templates/GameCanvas/hooks/useThumbnailBackfill");
const settle = () => act(async () => { await Bun.sleep(5); });
const root = createRoot(container as unknown as Element);

let form!: ReturnType<typeof useMapUpload>;
function Form() {
  const upload = useMapUpload();
  // eslint-disable-next-line react-hooks/globals -- The test drives the hook from outside.
  form = upload;
  return null;
}
await act(async () => { root.render(createElement(Form)); });
const map = new File(["map"], "map.png", { type: "image/png" });
const pick = async () => {
  const result = await form.startUpload(map);
  await settle();
  return { result, thumbnail: thumbnails.at(-1)! };
};

// The scene gets its thumbnail, also when that arrives after the scene was created. Closing the form later leaves it alone.
const attached = await pick();
form.attachThumbnail("new-scene" as Id<"scenes">);
form.discardThumbnail();
assert.deepEqual(saved, []);
attached.thumbnail.land();
await settle();
assert.deepEqual(saved.splice(0), ["new-scene https://files.invalid/thumbnail-1#4096x2048"]);
assert.deepEqual(deleted, []);

// A failed thumbnail leaves the map upload as it was, and the scene without one.
const failed = await pick();
assert.equal(failed.result?.[0].key, "map");
form.attachThumbnail("new-scene" as Id<"scenes">);
failed.thumbnail.fail();
await settle();
assert.deepEqual(saved, []);

// Opening the new scene was faster: this file is a duplicate. A removed map takes its thumbnail along.
saveAccepted = false;
const duplicate = await pick();
form.attachThumbnail("new-scene" as Id<"scenes">);
duplicate.thumbnail.land();
await settle();
saveAccepted = true;
saved.length = 0;
const canceled = await pick();
form.discardThumbnail();
canceled.thumbnail.land();
await settle();
assert.deepEqual(deleted, ["thumbnail-3", "thumbnail-4"]);

// The map itself failed, so nothing needs its thumbnail.
mapUpload = "fails";
const orphan = await pick();
orphan.thumbnail.land();
await settle();
assert.deepEqual(deleted.splice(0), ["thumbnail-3", "thumbnail-4", "thumbnail-5"]);

function Scene({ id }: { id: string | null }) {
  useThumbnailBackfill(id, texture);
  return null;
}
// Its picture is a shrunken copy (4096x2048), so the stored size must be the map's own.
const texture = { width: 8192, height: 4096, source: { resource: {} } } as unknown as Texture;
const open = async (id: string | null) => {
  await act(async () => { root.render(createElement(Scene, { key: `${id} ${Math.random()}`, id })); });
  await act(async () => { pageLoaded(); await Bun.sleep(5); });
};
const before = thumbnails.length;
// Players and scenes that already have a picture pass null.
await open(null);
assert.equal(thumbnails.length, before);
// Reopening the scene during the upload does not start a second one.
await open("old-scene");
await open("old-scene");
assert.equal(thumbnails.length, before + 1);
thumbnails.at(-1)!.land();
await settle();
assert.deepEqual(saved, [`old-scene https://files.invalid/thumbnail-${before + 1}#8192x4096`]);
assert.deepEqual(deleted, []);
// Another tab was first: this file is a duplicate.
saveAccepted = false;
await open("other-scene");
thumbnails.at(-1)!.land();
await settle();
assert.deepEqual(deleted, [`thumbnail-${before + 2}`]);
// Offline: nothing is saved, and the scene is not tried again.
await open("offline-scene");
thumbnails.at(-1)!.fail();
await settle();
await open("offline-scene");
assert.equal(thumbnails.length, before + 3);
assert.equal(saved.length, 2);

console.log("scene thumbnails verified");
process.exit(0);
