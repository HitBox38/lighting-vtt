import { v, type Infer } from "convex/values";
import {
  effectInstanceValidator,
  lightValidator,
  mirrorValidator,
  presetValidator,
  sceneDocValidator,
  scenePlayerValidator,
  tokenInstanceValidator,
  tokenTemplateValidator,
} from "../schema";
import type { Doc } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import { getCurrentUserIdOrNull } from "./auth";
import { canAuthenticatePlayer } from "./playerAuth";

/** Scene IDs and public roster IDs identify resources; they never authorize reads. */
export async function canReadScene(
  ctx: QueryCtx | MutationCtx,
  scene: Doc<"scenes">,
  proof: { playerId?: string; guestToken?: string } = {},
): Promise<boolean> {
  const userId = await getCurrentUserIdOrNull(ctx);
  if (userId !== null && (
    scene.creatorId === userId || scene.players?.some((player) => player.clerkUserId === userId)
  )) return true;
  return proof.playerId !== undefined &&
    await canAuthenticatePlayer(ctx, scene, proof.playerId, proof.guestToken);
}

/** `isCreator` tells the client which of the two scene shapes it received. */
export const creatorSceneValidator = v.object({ ...sceneDocValidator.fields, isCreator: v.literal(true) });

export const playerSceneValidator = v.object({
  _id: v.id("scenes"),
  isCreator: v.literal(false),
  name: v.string(),
  mapUrl: v.string(),
  updatedAt: v.number(),
  lights: v.array(lightValidator),
  mirrors: v.array(mirrorValidator),
  effects: v.array(effectInstanceValidator),
  /** Always empty: presets belong to the creator, but older clients read the field. */
  presets: v.array(presetValidator),
  tokenTemplates: v.array(tokenTemplateValidator),
  tokens: v.array(tokenInstanceValidator),
  players: v.array(scenePlayerValidator.pick("id", "playerName", "characterName", "tokenInstanceIds")),
  activePlayerIds: v.optional(v.array(v.string())),
  dmLastSeen: v.optional(v.number()),
});

function playerLight(light: Infer<typeof lightValidator>): Infer<typeof lightValidator> {
  const { id, x, y, radius, color, intensity } = light;
  const base = { id, x, y, radius, color, intensity };
  switch (light.type) {
    case "radial":
      return { ...base, type: light.type };
    case "conic":
      return { ...base, type: light.type, coneAngle: light.coneAngle, targetX: light.targetX, targetY: light.targetY };
    case "line":
      return { ...base, type: light.type, targetX: light.targetX, targetY: light.targetY };
    default: {
      const exhaustive: never = light;
      return exhaustive;
    }
  }
}

/**
 * What a player may see of a scene. Every field is copied by name, so anything
 * added to the scene schema stays private until it is listed here. Hidden items
 * are left out entirely, including a hidden token assigned to the caller.
 */
export function toPlayerScene(scene: Doc<"scenes">): Infer<typeof playerSceneValidator> {
  const tokens = (scene.tokens ?? []).filter((token) => !token.hidden);
  const tokenIds = new Set(tokens.map((token) => token.id));
  const templateIds = new Set(tokens.map((token) => token.templateId));
  return {
    _id: scene._id,
    isCreator: false,
    name: scene.name,
    mapUrl: scene.mapUrl,
    updatedAt: scene.updatedAt,
    lights: scene.lights.filter((light) => !light.hidden).map(playerLight),
    mirrors: scene.mirrors.filter((mirror) => !mirror.hidden)
      .map(({ id, x1, y1, x2, y2 }) => ({ id, x1, y1, x2, y2 })),
    effects: (scene.effects ?? []).filter((effect) => !effect.hidden)
      .map(({ id, effectId, version, x, y, radius, rotation, params }) => ({ id, effectId, version, x, y, radius, rotation, params })),
    presets: [],
    tokenTemplates: (scene.tokenTemplates ?? []).filter((template) => templateIds.has(template.id))
      .map(({ id, name, imageUrl, imageKey, borderColor }) => ({ id, name, imageUrl, imageKey, borderColor })),
    tokens: tokens.map(({ id, templateId, x, y, size, initiative }) => ({ id, templateId, x, y, size, initiative })),
    players: (scene.players ?? []).map(({ id, playerName, characterName, tokenInstanceIds }) => ({
      id, playerName, characterName, tokenInstanceIds: tokenInstanceIds.filter((tokenId) => tokenIds.has(tokenId)),
    })),
    activePlayerIds: scene.activePlayerIds,
    dmLastSeen: scene.dmLastSeen,
  };
}
