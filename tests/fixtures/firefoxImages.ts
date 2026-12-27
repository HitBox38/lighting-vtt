import assert from "node:assert/strict";
import { createTestContainer } from "./reactDom";

// Separate process: the browser is read once, when the modules load.
const firefox = process.argv[2] === "firefox";
Object.defineProperty(globalThis, "navigator", {
  value: { userAgent: firefox ? "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:150.0) Gecko/20100101 Firefox/150.0" : "Mozilla/5.0 Chrome/150.0.0.0 Safari/537.36" },
});
let broken = false;
class FakeImage {
  src = "";
  async decode() { if (broken) throw new Error("Invalid image request."); }
  removeAttribute() { this.src = ""; }
}
globalThis.Image = FakeImage as unknown as typeof Image;
const decoded: unknown[] = [];
globalThis.createImageBitmap = (async (source: unknown) => {
  decoded.push(source);
  if (broken) throw new Error("The source image could not be decoded.");
  return { width: 64, height: 32, close() {} };
}) as typeof createImageBitmap;
const live = new Set<string>();
URL.createObjectURL = () => { const url = `blob:${live.size}`; live.add(url); return url; };
URL.revokeObjectURL = (url) => { live.delete(url); };
let status = 200;
const fetched: string[] = [];
globalThis.fetch = (async (url: string) => { fetched.push(url); return new Response("image", { status }); }) as unknown as typeof fetch;

const container = createTestContainer("/");
const { act, createElement } = await import("react");
const { createRoot } = await import("react-dom/client");
const { Assets, loadTextures, Texture } = await import("pixi.js");
const { decodeImage } = await import("../../src/utils/decodeImage");
const { createThumbnail } = await import("../../src/utils/compressImage");
const { rememberUploadedMap } = await import("../../src/utils/uploadedMap");
const { useMapTexture } = await import("../../src/components/templates/GameCanvas/hooks/useMapTexture");
const { useTokenTextures } = await import("../../src/components/organisms/TokenLayer/hooks/useTokenTextures");

if (!firefox) {
  const { imageLoader } = await import("../../src/lib/imageLoader");
  let used = "";
  loadTextures.load = (async (url: string) => { used = url; return Texture.EMPTY; }) as never;
  assert.equal(await imageLoader.load!("map", undefined, undefined), Texture.EMPTY);
  assert.equal(used, "map");
  const blob = new Blob(["image"]);
  await decodeImage(blob);
  assert.deepEqual(decoded, [blob]);
  console.log("other browsers verified");
  process.exit(0);
}

await Assets.init({ skipDetections: true });
const errors: string[] = [];
console.error = (...args: unknown[]) => { errors.push(args.join(" ")); };
const root = createRoot(container as unknown as Element);
let map!: ReturnType<typeof useMapTexture>;
let tokens!: ReturnType<typeof useTokenTextures>;
const templates = [{ id: "token", name: "Token", imageUrl: "https://app.ufs.sh/f/token" }] as Parameters<typeof useTokenTextures>[0];
function Map({ url }: { url: string }) {
  // eslint-disable-next-line react-hooks/globals -- The test reads the hook from outside.
  map = useMapTexture(url);
  return null;
}
function Tokens() {
  // eslint-disable-next-line react-hooks/globals -- The test reads the hook from outside.
  tokens = useTokenTextures(templates);
  return null;
}
const show = (element: ReturnType<typeof createElement>) => act(async () => { root.render(element); await Bun.sleep(20); });

// Every way the app asks for an image decodes an <img>, never the blob: uploaded maps, maps by extension, tokens.
const uploaded = "https://app.ufs.sh/f/map";
await show(createElement(Map, { url: uploaded }));
assert.equal(map.mapTexture?.width, 64);
await show(createElement(Map, { url: "https://files.invalid/map@2x.png" }));
assert.equal(map.mapTexture?.source.resolution, 2);
await show(createElement(Tokens));
assert.equal(tokens.token.width, 64);
assert.equal(decoded.length, 3);
assert.ok(decoded.every((source) => source instanceof FakeImage));
assert.equal(live.size, 0);

// The texture is still cached and freed under its own URL.
const texture = Assets.get(uploaded);
await Assets.unload(uploaded);
assert.equal(texture.destroyed, true);
assert.equal(Assets.cache.has(uploaded), false);

// A map this tab has just uploaded comes from memory, and decodes an <img> too.
fetched.length = decoded.length = 0;
const fresh = "https://app.ufs.sh/f/fresh";
rememberUploadedMap(fresh, new File(["image"], "map.png"));
await show(createElement(Map, { url: fresh }));
assert.equal(map.mapTexture?.width, 64);
assert.equal(fetched.length, 1);
assert.match(fetched[0], /^blob:/);
assert.equal(decoded.length, 1);
assert.ok(decoded[0] instanceof FakeImage);
assert.equal(live.size, 0);

// The library picture of a new map decodes an <img> as well. There is no canvas here, so it stops after that.
decoded.length = 0;
await createThumbnail(new Blob(["image"])).catch(() => {});
assert.ok(decoded[0] instanceof FakeImage);
assert.equal(live.size, 0);

// A server error and a broken picture both reach the hook, and the next try works.
status = 500;
await show(createElement(Map, { url: uploaded }));
assert.equal(map.mapFailed, true);
assert.match(errors.join(), /500/);
status = 200;
broken = true;
await show(createElement(Map, { url: "https://app.ufs.sh/f/other" }));
assert.equal(map.mapFailed, true);
assert.match(errors.join(), /could not be decoded/);
broken = false;
await show(createElement(Map, { url: uploaded }));
assert.equal(map.mapFailed, false);
assert.equal(map.mapTexture?.width, 64);
assert.equal(live.size, 0);

console.log("Firefox verified");
process.exit(0);
