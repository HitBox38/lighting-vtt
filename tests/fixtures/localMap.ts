import { mock, spyOn } from "bun:test";
import assert from "node:assert/strict";
import { createTestContainer } from "./reactDom";

// Separate process: the real upload hooks and UploadThing client run against a fake network.
process.env.VITE_CONVEX_SITE_URL = "https://site.invalid";
const deleted: string[] = [];
const presigned: string[] = [];
const requests: FakeRequest[] = [];
class FakeRequest {
  static last = () => requests.at(-1)!;
  upload = new EventTarget();
  events = new EventTarget();
  status = 200;
  response: unknown;
  aborted = false;
  url = "";
  open(_method: string, url: string) { this.url = url; }
  setRequestHeader() {}
  addEventListener(type: string, listener: EventListener) { this.events.addEventListener(type, listener); }
  send() { requests.push(this); }
  abort() { this.aborted = true; }
  progress(loaded: number) { this.upload.dispatchEvent(Object.assign(new Event("progress"), { loaded })); }
  finish() {
    this.response = { ufsUrl: this.url.replace("ingest", "files"), serverData: null };
    this.events.dispatchEvent(new Event("load"));
  }
}
globalThis.XMLHttpRequest = FakeRequest as unknown as typeof XMLHttpRequest;
globalThis.fetch = (async (input: string | URL, init?: RequestInit) => {
  const url = String(input);
  if (url.endsWith("/delete")) {
    deleted.push(JSON.parse(init!.body as string).key);
    return Response.json({});
  }
  if (init?.method === "HEAD") return new Response(null, { headers: { "x-ut-range-start": "0" } });
  if (init?.method !== "POST") return Response.json([]);
  const { name } = JSON.parse(init.body as string).files[0];
  presigned.push(name);
  return Response.json([{ url: `https://ingest.invalid/${name}`, key: name, name, customId: null }]);
}) as typeof fetch;

mock.module("@clerk/react", () => ({ useAuth: () => ({ getToken: async () => "token" }) }));
mock.module("@posthog/react", () => ({ usePostHog: () => ({ capture() {} }) }));
mock.module("convex/react", () => ({ useMutation: () => async () => true }));
mock.module("../../src/lib/analytics", () => ({ ANALYTICS_EVENTS: {}, errorCategory: () => "test" }));
let preparing: Promise<void> | undefined;
mock.module("../../src/utils/compressImage", () => ({
  prepareImageUploads: async (files: File[]) => { await preparing; return files; },
  createThumbnail: async () => null,
}));

const container = createTestContainer("/");
const { act, createElement } = await import("react");
const { createRoot } = await import("react-dom/client");
const { loadTextures, Texture } = await import("pixi.js");
const { useMapUpload } = await import("../../src/utils/uploadthing");
const { takeUploadedMap, rememberUploadedMap } = await import("../../src/utils/uploadedMap");
const { mapLoader } = await import("../../src/components/templates/GameCanvas/mapLoader");
const { FileImage } = await import("../../src/components/atoms/FileImage");
const root = createRoot(container as unknown as Element);
const settle = () => act(async () => { await Bun.sleep(10); });
const image = (name: string) => new File(["0123456789"], name, { type: "image/png" });
const address = (name: string) => `https://files.invalid/${name}`;

let form!: ReturnType<typeof useMapUpload>;
const completed: string[] = [];
const errors: string[] = [];
function Form() {
  const upload = useMapUpload({
    onClientUploadComplete: ([file]) => { completed.push(file.key); },
    onUploadError: (error) => { errors.push(error.message); },
  });
  // eslint-disable-next-line react-hooks/globals -- The test drives the hook from outside.
  form = upload;
  return null;
}
await act(async () => { root.render(createElement(Form)); });
const pick = async (name: string) => { await act(async () => { void form.startUpload(image(name)); }); await settle(); };
const cancel = () => act(async () => { form.cancelUpload(); });
const finish = async (request = FakeRequest.last()) => { request.finish(); await settle(); };

// Cancelled halfway: the upload stops, the next map starts at once, and only that one arrives.
await pick("a");
assert.equal(form.isUploading, true);
FakeRequest.last().progress(5);
await cancel();
assert.equal(form.isUploading, false);
await settle();
assert.equal(FakeRequest.last().aborted, true);
await pick("b");
assert.equal(form.isUploading, true);
await finish();
assert.equal(form.isUploading, false);
assert.deepEqual(completed.splice(0), ["b"]);
assert.deepEqual(deleted, []);
assert.equal(await takeUploadedMap(address("b"))?.text(), "0123456789");

// Cancelled when the server may already have the file: it is deleted, and never shows up in the next form.
await pick("c");
FakeRequest.last().progress(10);
const late = FakeRequest.last();
await cancel();
assert.equal(form.isUploading, false);
await pick("d");
assert.equal(late.aborted, false);
await finish(late);
assert.deepEqual(deleted.splice(0), ["c"]);
assert.equal(form.isUploading, true);
await finish();
assert.deepEqual(completed.splice(0), ["d"]);

// Cancelled while the picture is still being compressed: nothing is sent.
const compressing = Promise.withResolvers<void>();
preparing = compressing.promise;
await pick("e");
await cancel();
assert.equal(form.isUploading, false);
compressing.resolve();
preparing = undefined;
await settle();
assert.equal(presigned.includes("e"), false);

// Replaced in one event: the new upload does not get the old one's aborted signal.
await pick("f");
await act(async () => { form.cancelUpload(); void form.startUpload(image("g")); });
await settle();
await finish();
assert.deepEqual(completed.splice(0), ["g"]);
assert.deepEqual(errors, []);

// A removed map is let go.
await cancel();
assert.equal(takeUploadedMap(address("g")), null);

// The scene reads the map from memory once. Another scene, or a file this browser cannot decode, downloads as always.
const live = new Set<string>();
let made = 0;
URL.createObjectURL = () => { const url = `blob:${++made}`; live.add(url); return url; };
URL.revokeObjectURL = (url) => { live.delete(url); };
const loaded: string[] = [];
const pixi = spyOn(loadTextures, "load").mockImplementation((async (url: string) => { loaded.push(url); return Texture.EMPTY; }) as never);
const open = (name: string) => mapLoader.load(address(name), undefined, undefined);
rememberUploadedMap(address("map"), image("map"));
await open("map");
await open("map");
assert.deepEqual(loaded.splice(0), ["blob:1", address("map")]);
rememberUploadedMap(address("map"), image("map"));
await open("other");
await open("map");
assert.deepEqual(loaded.splice(0), [address("other"), address("map")]);
rememberUploadedMap(address("broken"), image("broken"));
pixi.mockImplementation((async (url: string) => { loaded.push(url); throw new Error(`cannot decode ${url}`); }) as never);
await assert.rejects(open("broken"), /cannot decode https:/);
assert.deepEqual(loaded, ["blob:2", address("broken")]);
assert.equal(live.size, 0);

// The dialog's picture never keeps more than the file it shows.
const show = (file: File | null) => act(async () => { root.render(file && createElement(FileImage, { file, alt: "" })); });
await show(image("one"));
await show(image("two"));
assert.deepEqual([...live], ["blob:4"]);
await show(null);
assert.equal(live.size, 0);

console.log("local maps verified");
process.exit(0);
