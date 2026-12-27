import { afterEach, beforeEach, expect, mock, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { compressImage, prepareImageUploads } from "../src/utils/compressImage";

const originalDocument = Object.getOwnPropertyDescriptor(globalThis, "document");
const originalBitmap = Object.getOwnPropertyDescriptor(globalThis, "createImageBitmap");
const largeSize = 2 * 1024 * 1024;
let encoded: Blob | null;
let bitmap: { width: number; height: number; close: ReturnType<typeof mock> };
let canvas: { width: number; height: number; getContext: ReturnType<typeof mock>; toBlob: ReturnType<typeof mock> };
let decode: ReturnType<typeof mock>;

function jpeg(size = largeSize) {
  return new File([new Uint8Array([0xff, 0xd8, 0xff]), new Uint8Array(size - 3)], "map.original.jpg", {
    type: "image/jpeg", lastModified: 1234,
  });
}

function png(animated: boolean, size = largeSize) {
  const chunk = new Uint8Array(12);
  new DataView(chunk.buffer).setUint32(4, animated ? 0x6163544c : 0x49444154);
  return new File([new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]), chunk, new Uint8Array(size - 20)], "token.png", { type: "image/png" });
}

beforeEach(() => {
  encoded = new Blob([new Uint8Array(1000)], { type: "image/webp" });
  bitmap = { width: 4096, height: 2048, close: mock() };
  canvas = {
    width: 0, height: 0,
    getContext: mock(() => ({ drawImage: mock() })),
    toBlob: mock((callback: BlobCallback) => {
      expect([canvas.width, canvas.height]).toEqual([bitmap.width, bitmap.height]);
      callback(encoded);
    }),
  };
  decode = mock(async () => bitmap);
  Object.defineProperty(globalThis, "createImageBitmap", { configurable: true, value: decode });
  Object.defineProperty(globalThis, "document", { configurable: true, value: { createElement: () => canvas } });
});

afterEach(() => {
  for (const [name, descriptor] of [["document", originalDocument], ["createImageBitmap", originalBitmap]] as const) {
    if (descriptor) Object.defineProperty(globalThis, name, descriptor);
    else Reflect.deleteProperty(globalThis, name);
  }
});

test("small files and animated PNGs bypass decoding", async () => {
  for (const file of [jpeg(1024), png(true)]) expect(await compressImage(file)).toBe(file);
  expect(decode).not.toHaveBeenCalled();
});

test("a PNG below 1 MB becomes WebP only when that is at least four times smaller", async () => {
  const size = 200 * 1024;
  const file = png(false, size);
  bitmap.width = bitmap.height = 512;
  encoded = new Blob([new Uint8Array(size / 4)], { type: "image/webp" });
  const result = await compressImage(file);
  expect([result.name, result.type, result.size]).toEqual(["token.webp", "image/webp", size / 4]);
  // Pixel art and flat icons save less, and lossy WebP would blur them.
  encoded = new Blob([new Uint8Array(size / 4 + 1)], { type: "image/webp" });
  expect(await compressImage(file)).toBe(file);
  // A browser without a WebP encoder returns PNG.
  encoded = new Blob(["fallback"], { type: "image/png" });
  expect(await compressImage(file)).toBe(file);
  expect(bitmap.close).toHaveBeenCalledTimes(3);
});

test("a PNG below 1 MB that is already well packed is not encoded", async () => {
  const file = png(false, 200 * 1024);
  expect(await compressImage(file)).toBe(file);
  expect(canvas.toBlob).not.toHaveBeenCalled();
  expect(bitmap.close).toHaveBeenCalledTimes(1);
});

test("tiny PNGs, small animated PNGs and JPEGs below 1 MB bypass decoding", async () => {
  for (const file of [png(false, 32 * 1024 - 1), png(true, 200 * 1024), jpeg(1024 * 1024 - 1)]) {
    expect(await compressImage(file)).toBe(file);
  }
  expect(decode).not.toHaveBeenCalled();
});

test("large JPEG and static PNG become WebP without changing dimensions", async () => {
  for (const file of [jpeg(), png(false)]) {
    const result = await compressImage(file);
    expect(result).not.toBe(file);
    expect(result.name).toBe(file.name.replace(/\.[^.]+$/, ".webp"));
    expect(result.type).toBe("image/webp");
    expect(result.lastModified).toBe(file.lastModified);
    expect(result.size).toBe(1000);
  }
  expect(canvas.toBlob).toHaveBeenCalledWith(expect.any(Function), "image/webp", 0.9);
  expect(bitmap.close).toHaveBeenCalledTimes(2);
  expect([canvas.width, canvas.height]).toEqual([0, 0]);
});

test("original survives when encoding is larger, savings are trivial, or encoding is unsupported", async () => {
  const file = jpeg();
  for (const result of [null, new Blob(["fallback"], { type: "image/png" }),
    new Blob([new Uint8Array(largeSize + 1)], { type: "image/webp" }),
    new Blob([new Uint8Array(largeSize * 0.95)], { type: "image/webp" })]) {
    encoded = result;
    expect(await compressImage(file)).toBe(file);
  }
  expect(bitmap.close).toHaveBeenCalledTimes(4);
});

test("decoder and encoder failures preserve the upload and release allocated resources", async () => {
  const file = jpeg();
  decode.mockRejectedValueOnce(new Error("decode failed"));
  expect(await compressImage(file)).toBe(file);
  canvas.toBlob.mockImplementationOnce(() => { throw new Error("encode failed"); });
  expect(await compressImage(file)).toBe(file);
  expect(bitmap.close).toHaveBeenCalledTimes(1);
  expect(canvas.width).toBe(0);
});

test("an image longer than maxSide is shrunk to it, also above the canvas limit and as a JPEG below 1 MB", async () => {
  for (const [file, width, height, ...expected] of [
    [jpeg(), 3024, 4032, 768, 1024], [jpeg(), 8064, 6048, 1024, 768], [jpeg(200 * 1024), 1200, 1600, 768, 1024], [png(false), 9000, 1, 1024, 1],
  ] as const) {
    const full = { width, height, close: mock() };
    decode.mockResolvedValueOnce(full);
    decode.mockImplementationOnce(async (source, { resizeWidth, resizeHeight }) => {
      expect(source).toBe(full);
      return bitmap = { width: resizeWidth, height: resizeHeight, close: mock() };
    });
    const result = await compressImage(file, 1024);
    expect([result.type, result.size, bitmap.width, bitmap.height]).toEqual(["image/webp", 1000, ...expected]);
    expect(full.close).toHaveBeenCalledTimes(1);
    expect(bitmap.close).toHaveBeenCalledTimes(1);
  }
});

test("a shrunk image keeps its own type when WebP is unsupported or would blur it, and is never larger than the original", async () => {
  bitmap = { width: 1024, height: 1024, close: mock() };
  const shrink = (file: File, small = new Blob(["small"])) => {
    decode.mockResolvedValueOnce({ width: 2048, height: 2048, close: mock() });
    canvas.toBlob.mockImplementation((callback: BlobCallback, type: string) => {
      callback(new Blob([small], { type: type === "image/webp" ? "image/png" : type }));
    });
    return compressImage(file, 1024);
  };
  expect((await shrink(jpeg())).name).toBe("map.original.jpeg");
  expect((await shrink(png(false))).type).toBe("image/png");
  canvas.toBlob.mockClear();
  expect((await shrink(png(false, 200 * 1024))).type).toBe("image/png");
  expect(canvas.toBlob).toHaveBeenCalledTimes(1);
  const file = jpeg();
  expect(await shrink(file, new Blob([new Uint8Array(largeSize + 1)]))).toBe(file);
  decode.mockResolvedValueOnce({ width: 2048, height: 2048, close: mock() });
  decode.mockRejectedValueOnce(new Error("resize failed"));
  expect(await compressImage(file, 1024)).toBe(file);
});

test("maxSide leaves smaller images, animations and other formats as they were", async () => {
  bitmap.width = bitmap.height = 1024;
  const gif = new File([new Uint8Array(largeSize)], "token.gif", { type: "image/gif" });
  const webp = new File([new Uint8Array(largeSize)], "token.webp", { type: "image/webp" });
  for (const file of [jpeg(200 * 1024), png(true), gif, webp]) expect(await compressImage(file, 1024)).toBe(file);
  expect(decode).toHaveBeenCalledTimes(1);
});

test("excessively large dimensions bypass canvas encoding instead of downscaling", async () => {
  bitmap.width = bitmap.height = 8192;
  const file = jpeg();
  expect(await compressImage(file)).toBe(file);
  expect(canvas.getContext).not.toHaveBeenCalled();
  expect(bitmap.close).toHaveBeenCalledTimes(1);
});

test("malformed or mislabeled PNG files are not flattened", async () => {
  const file = new File([new Uint8Array(largeSize)], "animation.png", { type: "image/png" });
  expect(await compressImage(file)).toBe(file);
  expect(decode).not.toHaveBeenCalled();
});

test("existing before-upload callbacks run first and their selection/order is preserved", async () => {
  const input = [jpeg()];
  const replacement = png(false);
  const small = jpeg(500);
  const callback = mock(async (files: File[]) => {
    expect(files).toBe(input);
    return [small, replacement];
  });
  const result = await prepareImageUploads(input, callback);
  expect(result[0]).toBe(small);
  expect(result[1].name).toBe("token.webp");
  expect(decode).toHaveBeenCalledTimes(1);
});

test("only token uploads are shrunk, maps and thumbnails keep their size", () => {
  const fixture = resolve(import.meta.dir, "fixtures/tokenUploadSize.tsx");
  const result = spawnSync(process.execPath, ["--tsconfig-override", "tsconfig.app.json", fixture], { encoding: "utf8" });
  expect(result.status, result.stderr).toBe(0);
  expect(result.stdout).toContain("token upload size verified");
}, 30_000);
