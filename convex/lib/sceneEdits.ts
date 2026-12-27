import { v } from "convex/values";
import { effectInstanceSchema } from "../../shared/effects";
import { mergeItems, type ItemEdit } from "../../shared/sceneEdits";
import type { Doc } from "../_generated/dataModel";

/** Matches `ItemEdit` in shared/sceneEdits.ts. */
export const itemEditValidator = v.object({ id: v.string(), fields: v.array(v.string()) });

type Content = Pick<Doc<"scenes">, "lights" | "mirrors" | "effects" | "tokenTemplates" | "tokens">;

/** `mergeItems` for everything that autosave stores. */
export function mergeScene(scene: Doc<"scenes">, sent: Content, edits: ItemEdit[]) {
  const playerTokens = new Set((scene.players ?? []).flatMap((player) => player.tokenInstanceIds));
  const lights = mergeItems(scene.lights, sent.lights, edits);
  const mirrors = mergeItems(scene.mirrors, sent.mirrors, edits);
  // Pages leave out stored effects that are no longer valid, and those would make every save fail here.
  const storedEffects = (scene.effects ?? []).filter((effect) => effectInstanceSchema.safeParse(effect).success);
  const effects = mergeItems(storedEffects, sent.effects ?? [], edits);
  const tokenTemplates = mergeItems(scene.tokenTemplates ?? [], sent.tokenTemplates ?? [], edits);
  const tokens = mergeItems(scene.tokens ?? [], sent.tokens ?? [], edits, (id) => playerTokens.has(id));
  return {
    lights: lights.items, mirrors: mirrors.items, effects: effects.items, tokenTemplates: tokenTemplates.items, tokens: tokens.items,
    unseen: [lights, mirrors, effects, tokenTemplates, tokens].some(({ unseen }) => unseen),
  };
}
