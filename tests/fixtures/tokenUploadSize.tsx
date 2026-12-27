import assert from "node:assert/strict";
import { mock } from "bun:test";
import { renderToString } from "react-dom/server";

// Separate process: Bun module mocks are global. The upload library, sign-in and analytics are fake.
let prepare!: (files: File[]) => Promise<File[]>;
mock.module("@uploadthing/react", () => ({
  generateReactHelpers: () => ({
    useUploadThing: (_: string, options: { onBeforeUploadBegin: typeof prepare }) => {
      prepare = options.onBeforeUploadBegin;
      return { startUpload: async () => [], isUploading: false };
    },
  }),
  generateUploadButton: () => () => null,
  generateUploadDropzone: () => () => null,
}));
mock.module("@clerk/react", () => ({ useAuth: () => ({ getToken: async () => null }) }));
mock.module("@posthog/react", () => ({ usePostHog: () => ({ capture() {} }) }));

let size: number[] = [];
globalThis.createImageBitmap = (async (_: unknown, options?: ImageBitmapOptions) => ({
  width: options?.resizeWidth ?? 3000, height: options?.resizeHeight ?? 4000, close() {},
})) as never;
globalThis.document = { createElement: () => ({
  getContext: () => ({ drawImage: (_: unknown, ...box: number[]) => { size = box.slice(2); } }),
  toBlob: (done: BlobCallback) => done(new Blob(["small"], { type: "image/webp" })),
}) } as never;

const { useUploadThing } = await import("../../src/utils/uploadthing");
const photo = new File([new Uint8Array([0xff, 0xd8, 0xff]), new Uint8Array(2 * 1024 * 1024)], "photo.jpg", { type: "image/jpeg" });
for (const [purpose, ...expected] of [["token", 768, 1024], ["map", 3000, 4000], ["thumbnail", 3000, 4000]] as const) {
  const Upload = () => { useUploadThing("imageUploader", undefined, purpose); return null; };
  renderToString(<Upload />);
  assert.equal((await prepare([photo]))[0].name, "photo.webp");
  assert.deepEqual(size, expected);
}
console.log("token upload size verified");
process.exit(0);
