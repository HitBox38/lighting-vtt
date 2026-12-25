import { useEffect, useRef } from "react";
import type { TokenInstance } from "@shared/index";

import { getScenePlayers } from "@/pages/ScenePage/helpers";
import type { SceneSnapshot } from "@/pages/ScenePage/types";
import { acceptServerMoves } from "@/stores/lightStore/persistScene";
import { useTokenStore } from "@/stores/tokenStore/tokenStore";

export function usePlayerTokenPositions({
  scene,
  sceneLoaded,
  isGM,
  isRemotePlayer,
}: {
  scene: SceneSnapshot | null | undefined;
  sceneLoaded: boolean;
  isGM: boolean;
  isRemotePlayer: boolean;
}) {
  const previousTokensRef = useRef<TokenInstance[]>([]);

  useEffect(() => {
    const previousTokens = previousTokensRef.current;
    const incomingTokens = (scene?.tokens ?? []) as TokenInstance[];
    previousTokensRef.current = sceneLoaded ? incomingTokens : [];
    if (!isGM || isRemotePlayer || !sceneLoaded || !scene) {
      return;
    }
    const playerTokenIds = new Set(getScenePlayers(scene).flatMap((player) => player.tokenInstanceIds));
    const previousById = new Map(previousTokens.map((token) => [token.id, token]));
    const localById = new Map(useTokenStore.getState().tokens.map((token) => [token.id, token]));
    const isAt = (token: TokenInstance | undefined, { x, y }: TokenInstance) => token?.x === x && token.y === y;
    acceptServerMoves(incomingTokens.filter((token) =>
      playerTokenIds.has(token.id) &&
      // Only what changed on the server: any other difference is the DM's own move that is not saved yet.
      !isAt(previousById.get(token.id), token) &&
      !isAt(localById.get(token.id), token)));
  }, [isGM, isRemotePlayer, sceneLoaded, scene]);
}
