import {
  isValidTokenPosition,
  type TokenInstance,
  tokenInstanceSchema,
  type TokenTemplate,
  tokenTemplateSchema,
} from "@shared/index";

import { createId } from "@/lib/createId";
import type { TokenTemplateCreateInput } from "@/stores/tokenStore/types";

export const buildTokenTemplate = (template: TokenTemplateCreateInput): TokenTemplate => {
  return tokenTemplateSchema.parse({
    id: createId(),
    ...template,
  });
};

export const buildTokenInstance = (templateId: string, x: number, y: number): TokenInstance => {
  return tokenInstanceSchema.parse({
    id: createId(),
    templateId,
    x,
    y,
  });
};

/** Just inside the top-left corner of the map. */
const FALLBACK_TOKEN_POSITION = { x: 100, y: 100 };

/** Move tokens whose stored position cannot be drawn or edited back onto the map. */
export const repairTokenPositions = (tokens: TokenInstance[]): TokenInstance[] =>
  tokens.map((token) =>
    isValidTokenPosition(token) ? token : { ...token, ...FALLBACK_TOKEN_POSITION },
  );

export const getTokenStateHash = (
  tokenTemplates: TokenTemplate[],
  tokens: TokenInstance[],
): string => {
  return JSON.stringify({ tokenTemplates, tokens });
};

export const rollD20 = (): number => Math.floor(Math.random() * 20) + 1;
