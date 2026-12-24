import type { FunctionReturnType } from "convex/server";
import type { api } from "../../../convex/_generated/api";

/** The creator's full document, or the player view everyone else receives. */
export type SceneSnapshot = NonNullable<FunctionReturnType<typeof api.scenes.getById>>;

export type SceneRole = "remote_player" | "gm" | "player";

export interface ScenePlayerSnapshot {
  id: string;
  playerName: string;
  characterName: string;
  tokenInstanceIds: string[];
}
