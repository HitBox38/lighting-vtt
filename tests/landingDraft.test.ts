import { afterEach, beforeEach, expect, test } from "bun:test";
import { describeDraft, restoreDraft, stageDraft, type SceneDraft } from "../src/pages/LandingPage/sceneDraft/draft";
import { forgetDraft } from "../src/pages/LandingPage/sceneDraft/storage";

const draft: SceneDraft = {
  file: new File([new Uint8Array([0, 123, 128, 255])], "Winterkeep.png", { type: "image/png" }),
  lights: [{ id: "torch", type: "radial", color: "#ffd079", intensity: 0.92, radius: 137, x: 77, y: 182, locked: false, hidden: false }],
  mirrors: [{ id: "glass", x1: 6, y1: 8, x2: 30, y2: 20, locked: false, hidden: false, fixedWidth: false }],
};

const originalStorage = Object.getOwnPropertyDescriptor(globalThis, "sessionStorage");
const originalReader = Object.getOwnPropertyDescriptor(globalThis, "FileReader");
let entry: string | null;
let quota: number;

beforeEach(() => {
  entry = null;
  quota = Infinity;
  Object.defineProperty(globalThis, "sessionStorage", { configurable: true, value: {
    setItem(_key: string, value: string) {
      if (value.length > quota) throw new Error("quota");
      entry = value;
    },
    getItem: () => entry,
    removeItem: () => { entry = null; },
  } });
  Object.defineProperty(globalThis, "FileReader", { configurable: true, value: class {
    result = "";
    onload = () => {};
    async readAsDataURL(file: File) {
      this.result = "data:" + file.type + ";base64," + Buffer.from(await file.arrayBuffer()).toString("base64");
      this.onload();
    }
  } });
});

afterEach(() => {
  for (const [name, original] of [["sessionStorage", originalStorage], ["FileReader", originalReader]] as const) {
    if (original) Object.defineProperty(globalThis, name, original);
    else Reflect.deleteProperty(globalThis, name);
  }
});

test("the map and world-space lighting survive an auth redirect until explicitly discarded", async () => {
  await stageDraft(draft);
  const restored = restoreDraft();
  expect(restored?.file).toBeInstanceOf(File);
  expect(await restored?.file?.arrayBuffer()).toEqual(await draft.file.arrayBuffer());
  expect({ ...restored, file: null }).toEqual({ ...describeDraft(draft), file: null });
  expect(restoreDraft()?.file?.name).toBe(draft.file.name);
  forgetDraft();
  expect(restoreDraft()).toBeNull();
});

test("when the image exceeds tab storage keep the lighting and require the map again", async () => {
  await stageDraft(draft);
  quota = entry!.length - 1;
  await stageDraft(draft);
  expect(restoreDraft()).toEqual({ ...describeDraft(draft), file: null });
});

test("removing a map while its file is being read clears the staged draft", async () => {
  const reading = stageDraft(draft);
  forgetDraft();
  await reading;
  expect(restoreDraft()).toBeNull();
});

test("an expired, invalid or empty draft cannot be submitted", async () => {
  expect(restoreDraft()).toBeNull();
  await stageDraft(draft);
  const stored = JSON.parse(entry!);
  entry = JSON.stringify({ ...stored, savedAt: Date.now() - 31 * 60 * 1000 });
  expect(restoreDraft()).toBeNull();
  entry = JSON.stringify({ ...stored, lights: [{ radius: 0 }] });
  expect(restoreDraft()).toBeNull();
  entry = JSON.stringify({ ...stored, lights: [] });
  expect(restoreDraft()).toBeNull();
  entry = "invalid";
  expect(restoreDraft()).toBeNull();
});

test("refuse the redirect when tab storage is unavailable", async () => {
  quota = 0;
  await expect(stageDraft(draft)).rejects.toThrow("quota");
});
