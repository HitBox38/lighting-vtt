import {
  DEFAULT_CONE_ANGLE,
  DEFAULT_LIGHT_COLOR,
  DEFAULT_LIGHT_INTENSITY,
  DEFAULT_LIGHT_RADIUS,
  DEFAULT_MIRROR_LENGTH,
  type Light,
  type LightType,
  type Mirror,
  type TokenInstance,
  type TokenTemplate,
  lightSchema,
  mirrorSchema,
} from "@shared/index";
import {
  DEFAULT_EFFECT_RADIUS,
  type EffectInstance,
  clampEffectRadius,
  effectInstanceSchema,
  sanitizeEffectInstances,
} from "@shared/effects";
import type { ItemEdit } from "@shared/sceneEdits";

import { createId } from "@/lib/createId";
import type { AddEffectInput } from "@/stores/lightStore/types";

export const getIsGM = (): boolean => {
  if (typeof window === "undefined") return true;
  const params = new URLSearchParams(window.location.search);
  return params.get("isGM") !== "false";
};

export const buildLight = (type: LightType, x: number, y: number): Light => {
  const base = {
    id: createId(),
    type,
    x,
    y,
    radius: DEFAULT_LIGHT_RADIUS,
    color: DEFAULT_LIGHT_COLOR,
    intensity: DEFAULT_LIGHT_INTENSITY,
  };

  switch (type) {
    case "radial":
      return lightSchema.parse(base);
    case "line":
      return lightSchema.parse({
        ...base,
        radius: 10,
        targetX: x + DEFAULT_LIGHT_RADIUS,
        targetY: y,
      });
    case "conic":
      return lightSchema.parse({
        ...base,
        coneAngle: DEFAULT_CONE_ANGLE,
        targetX: x + DEFAULT_LIGHT_RADIUS,
        targetY: y,
      });
    default: {
      const _exhaustive: never = type;
      return _exhaustive;
    }
  }
};

export const buildMirror = (x: number, y: number): Mirror => {
  const halfLength = DEFAULT_MIRROR_LENGTH / 2;
  return mirrorSchema.parse({
    id: createId(),
    x1: x - halfLength,
    y1: y,
    x2: x + halfLength,
    y2: y,
  });
};

export const buildEffect = (input: AddEffectInput): EffectInstance => {
  return effectInstanceSchema.parse({
    id: createId(),
    effectId: input.effectId,
    version: input.version,
    x: input.x,
    y: input.y,
    radius: clampEffectRadius(input.radius ?? DEFAULT_EFFECT_RADIUS),
    rotation: 0,
    params: input.params,
  });
};

export const importEffects = (
  effects: readonly unknown[] | undefined,
  source: string,
): EffectInstance[] =>
  sanitizeEffectInstances(JSON.parse(JSON.stringify(effects ?? [])) as unknown[], (index, reason) => {
    console.warn(`[lightStore] dropped effect #${index} from ${source}: ${reason}`);
  });

export const computeStateHash = (
  lights: Light[],
  mirrors: Mirror[],
  effects: EffectInstance[],
  tokenTemplates: TokenTemplate[],
  tokens: TokenInstance[],
): string => {
  return JSON.stringify({ lights, mirrors, effects, tokenTemplates, tokens });
};

type Item = Record<string, unknown> & { id: string };

const itemsOf = (stateHash: string) =>
  new Map(Object.values(JSON.parse(stateHash) as Record<string, Item[]>).flat().map((item) => [item.id, item]));

/**
 * The items and fields in which `next` differs from any of the states that the server may have from this tab:
 * its last finished save, or one still on its way. All are results of `computeStateHash`.
 */
export const listEdits = (known: string[], next: string): ItemEdit[] => {
  const after = itemsOf(next);
  const edits = new Map<string, Set<string>>();
  for (const before of known.map(itemsOf)) {
    for (const id of new Set([...before.keys(), ...after.keys()])) {
      const [old, item] = [before.get(id), after.get(id)];
      const fields = Object.keys({ ...old, ...item }).filter((field) => JSON.stringify(old?.[field]) !== JSON.stringify(item?.[field]));
      if (fields.length) edits.set(id, new Set([...(edits.get(id) ?? []), ...fields]));
    }
  }
  return [...edits].map(([id, fields]) => ({ id, fields: [...fields] }));
};
