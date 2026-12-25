import { z } from "zod";
import type { EffectInstance } from "./effects";

// --- LIGHTS ---
const HEX_COLOR = /^#(?:[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/;

const sharedFields = {
  id: z.string().min(1, "Light id is required"),
  x: z.number(),
  y: z.number(),
  radius: z.number().positive(),
  color: z.string().regex(HEX_COLOR, "Color must be a hex string like #RRGGBB"),
  intensity: z.number().min(0).max(1),
  locked: z.boolean().optional().default(false),
  hidden: z.boolean().optional().default(false),
};

export const radialLightSchema = z
  .object({
    ...sharedFields,
    type: z.literal("radial"),
  })
  .strict();

export const conicLightSchema = z
  .object({
    ...sharedFields,
    type: z.literal("conic"),
    coneAngle: z.number().min(1).max(360),
    targetX: z.number(),
    targetY: z.number(),
  })
  .strict();

export const lineLightSchema = z
  .object({
    ...sharedFields,
    type: z.literal("line"),
    targetX: z.number(),
    targetY: z.number(),
  })
  .strict();

export const lightSchema = z.discriminatedUnion("type", [
  radialLightSchema,
  conicLightSchema,
  lineLightSchema,
]);

export type Light = z.infer<typeof lightSchema>;
export type RadialLight = z.infer<typeof radialLightSchema>;
export type ConicLight = z.infer<typeof conicLightSchema>;
export type LineLight = z.infer<typeof lineLightSchema>;
export type LightType = Light["type"];
interface LightUpdatableFields {
  type?: LightType;
  x?: number;
  y?: number;
  radius?: number;
  color?: string;
  intensity?: number;
  locked?: boolean;
  hidden?: boolean;
  coneAngle?: number;
  targetX?: number;
  targetY?: number;
}

export type LightUpdate = LightUpdatableFields;

export const DEFAULT_LIGHT_COLOR = "#ffffff";
export const DEFAULT_LIGHT_RADIUS = 300;
export const DEFAULT_LIGHT_INTENSITY = 1;
export const DEFAULT_CONE_ANGLE = 60;

// --- MIRRORS ---

export const mirrorSchema = z
  .object({
    id: z.string().min(1, "Mirror id is required"),
    x1: z.number(),
    y1: z.number(),
    x2: z.number(),
    y2: z.number(),
    locked: z.boolean().optional().default(false),
    fixedWidth: z.boolean().optional().default(false),
    hidden: z.boolean().optional().default(false),
  })
  .strict();

export type Mirror = z.infer<typeof mirrorSchema>;

interface MirrorUpdatableFields {
  x1?: number;
  y1?: number;
  x2?: number;
  y2?: number;
  locked?: boolean;
  fixedWidth?: boolean;
  hidden?: boolean;
}

export type MirrorUpdate = MirrorUpdatableFields;

export const DEFAULT_MIRROR_LENGTH = 200;

// --- TOKENS ---

export const tokenTemplateSchema = z
  .object({
    id: z.string().min(1, "Token template id is required"),
    name: z.string().min(1, "Token template name is required"),
    imageUrl: z.string().url("Token image must be a valid URL"),
    imageKey: z.string().min(1, "Token image key is required"),
    borderColor: z
      .string()
      .regex(HEX_COLOR, "Border color must be a hex string like #RRGGBB")
      .optional()
      .default("#ffffff"),
  })
  .strict();

export type TokenTemplate = z.infer<typeof tokenTemplateSchema>;

interface TokenTemplateUpdatableFields {
  name?: string;
  imageUrl?: string;
  imageKey?: string;
  borderColor?: string;
}

export type TokenTemplateUpdate = TokenTemplateUpdatableFields;

export const tokenInstanceSchema = z
  .object({
    id: z.string().min(1, "Token instance id is required"),
    templateId: z.string().min(1, "Token template id is required"),
    x: z.number(),
    y: z.number(),
    size: z.number().positive().optional().default(22),
    hidden: z.boolean().optional().default(false),
    initiative: z.number().int().min(1).max(20).optional(),
  })
  .strict();

export type TokenInstance = z.infer<typeof tokenInstanceSchema>;

interface TokenInstanceUpdatableFields {
  templateId?: string;
  x?: number;
  y?: number;
  size?: number;
  hidden?: boolean;
  initiative?: number;
}

export type TokenInstanceUpdate = TokenInstanceUpdatableFields;

/** Far beyond any map size, in map pixels, while keeping rendering math safe. */
export const MAX_TOKEN_COORDINATE = 1_000_000;

/** Comparisons with NaN are false, so this also requires finite numbers. */
export const isValidTokenPosition = ({ x, y }: { x: number; y: number }): boolean =>
  Math.abs(x) <= MAX_TOKEN_COORDINATE && Math.abs(y) <= MAX_TOKEN_COORDINATE;

/** Just inside the top-left corner of the map. */
const FALLBACK_TOKEN_POSITION = { x: 100, y: 100 };

/** Move tokens whose stored position cannot be drawn or edited back onto the map. */
export const repairTokenPositions = <T extends { x: number; y: number }>(tokens: T[]): T[] =>
  tokens.map((token) =>
    isValidTokenPosition(token) ? token : { ...token, ...FALLBACK_TOKEN_POSITION },
  );

export type TokenMove = { id: string; x: number; y: number; from: { x: number; y: number } };

/**
 * A move counts only while the scene still has the token where the move started. So whatever else changes
 * the scene keeps the move, and whatever stores another position replaces it. Unusable old positions can be NaN.
 */
export const isMoveOf = (token: { id: string; x: number; y: number }, { id, from }: TokenMove): boolean =>
  id === token.id && Object.is(from.x, token.x) && Object.is(from.y, token.y);

/** Puts the token moves that are stored next to a scene into that scene. */
export const withTokenMoves = <T extends { id: string; x: number; y: number }, S extends { updatedAt: number; tokens?: T[] }>(
  scene: S,
  row: { updatedAt: number; moved: TokenMove[] } | null,
): S => {
  if (!row) return scene;
  const movedById = new Map(row.moved.map((move) => [move.id, move]));
  return {
    ...scene,
    updatedAt: Math.max(scene.updatedAt, row.updatedAt),
    tokens: scene.tokens?.map((token) => {
      const move = movedById.get(token.id);
      return move && isMoveOf(token, move) ? { ...token, x: move.x, y: move.y } : token;
    }),
  };
};

// --- SCENE PLAYERS ---

export const scenePlayerSchema = z
  .object({
    id: z.string().min(1, "Player id is required"),
    playerName: z.string().min(1, "Player name is required"),
    characterName: z.string().min(1, "Character name is required"),
    clerkUserId: z.string().optional(),
    tokenInstanceIds: z.array(z.string()),
  })
  .strict();

export type ScenePlayer = z.infer<typeof scenePlayerSchema>;

interface ScenePlayerUpdatableFields {
  playerName?: string;
  characterName?: string;
  clerkUserId?: string;
  tokenInstanceIds?: string[];
}

export type ScenePlayerUpdate = ScenePlayerUpdatableFields;

// --- SCENES / PRESETS ---

export type LightPreset = {
  id: string;
  name: string;
  lights: Light[];
  mirrors: Mirror[];
  /** Optional for presets saved before effects existed. */
  effects?: EffectInstance[];
};
