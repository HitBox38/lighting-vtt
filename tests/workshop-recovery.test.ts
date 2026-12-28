import { expect, test } from "bun:test";
import type { Renderer, WebGPURenderer } from "pixi.js";
import { watchDeviceLoss } from "../src/lib/effects/deviceLoss";
import {
  newEffectDraft,
  recoveryDraftSchema,
  toDefinition,
} from "../src/pages/EffectEditorPage/hooks/useEffectDraft";
import { effectDefinitionSchema } from "../shared/effects";

test("a lost WebGPU device reports failure without triggering a restore loop", async () => {
  const renderer = {
    runners: { destroy: { add() {}, remove() {} } },
    gpu: { device: { lost: Promise.resolve({ reason: "unknown" }) } },
  } as unknown as WebGPURenderer;
  const events: string[] = [];
  const stop = watchDeviceLoss(renderer, "webgpu", {
    onLost: () => events.push("lost"),
    onRestored: () => events.push("restored"),
  });
  await Promise.resolve();
  expect(events).toEqual(["lost"]);
  stop();
  const cancel = watchDeviceLoss(renderer, "webgpu", {
    onLost: () => events.push("late"),
    onRestored: () => events.push("restored"),
  });
  cancel();
  await Promise.resolve();
  expect(events).toEqual(["lost"]);
});

test("Pixi shutdown before React cleanup suppresses context loss, but live WebGL still recovers", () => {
  const canvas = new EventTarget();
  const events: string[] = [];
  let lifecycle: { destroy(): void } | undefined;
  const renderer = {
    canvas,
    runners: { destroy: {
      add(listener: { destroy(): void }) { lifecycle = listener; },
      remove() { throw new Error("Cannot mutate a running or destroyed runner"); },
    } },
  } as unknown as Renderer;
  const stop = watchDeviceLoss(renderer, "webgl", {
    onLost: () => events.push("lost"),
    onRestored: () => events.push("restored"),
  });
  const liveLoss = new Event("webglcontextlost", { cancelable: true });
  canvas.dispatchEvent(liveLoss);
  expect(liveLoss.defaultPrevented).toBe(true);
  canvas.dispatchEvent(new Event("webglcontextrestored"));
  lifecycle!.destroy();
  canvas.dispatchEvent(new Event("webglcontextlost"));
  stop();
  expect(events).toEqual(["lost", "restored"]);
});

test("intentionally destroying the WebGPU device is not a graphics failure", async () => {
  const renderer = {
    runners: { destroy: { add() {}, remove() {} } },
    gpu: { device: { lost: Promise.resolve({ reason: "destroyed" }) } },
  } as unknown as WebGPURenderer;
  const events: string[] = [];
  const stop = watchDeviceLoss(renderer, "webgpu", {
    onLost: () => events.push("lost"),
    onRestored: () => events.push("restored"),
  });
  await Promise.resolve();
  stop();
  expect(events).toEqual([]);
});

test("unfinished drafts recover even when they cannot yet be saved", () => {
  const draft = {
    ...newEffectDraft(),
    name: "",
    wgsl: "",
    params: [
      {
        key: "",
        label: "",
        type: "number" as const,
        min: 10,
        max: 1,
        step: 0,
        default: 4,
      },
    ],
  };
  expect(effectDefinitionSchema.safeParse(toDefinition(draft)).success).toBe(
    false,
  );
  expect(recoveryDraftSchema.parse(draft)).toEqual(draft);
  expect(
    recoveryDraftSchema.safeParse({ ...draft, params: "broken" }).success,
  ).toBe(false);
});
