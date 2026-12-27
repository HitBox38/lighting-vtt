import { useEffect, useRef } from "react";
import type { Light, LightPreset, Mirror, TokenInstance, TokenTemplate } from "@shared/index";
import type { EffectInstance } from "@shared/effects";

import { getSceneCreatorId } from "@/pages/ScenePage/helpers";
import type { SceneSnapshot } from "@/pages/ScenePage/types";
import { useLightStore } from "@/stores/lightStore/lightStore";
import { restoreUnsavedEdits } from "@/stores/lightStore/persistScene";
import { useTokenStore } from "@/stores/tokenStore/tokenStore";

export function useLoadScene(
  scene: SceneSnapshot | null | undefined,
  sceneId: string | null,
) {
  const loadScene = useLightStore((state) => state.loadScene);
  const loadSceneTokens = useTokenStore((state) => state.loadSceneTokens);
  const storeSceneId = useLightStore((state) => state.sceneId);
  const storeCreatorId = useLightStore((state) => state.creatorId);
  // Signing in or out switches between the full scene and the player view, so
  // load again: the creator must never keep editing the player's subset.
  const sceneLoaded = storeSceneId === sceneId && (!scene || storeCreatorId === getSceneCreatorId(scene));
  const lastAppliedUpdatedAtRef = useRef<number | null>(null);

  useEffect(() => {
    if (!scene || !sceneId || sceneLoaded) {
      return;
    }
    loadScene(
      sceneId,
      getSceneCreatorId(scene),
      (scene.lights ?? []) as Light[],
      (scene.mirrors ?? []) as Mirror[],
      (scene.effects ?? []) as EffectInstance[],
      (scene.tokenTemplates ?? []) as TokenTemplate[],
      (scene.tokens ?? []) as TokenInstance[],
      (scene.presets ?? []) as LightPreset[],
    );
    loadSceneTokens(
      (scene.tokenTemplates ?? []) as TokenTemplate[],
      (scene.tokens ?? []) as TokenInstance[],
    );
    lastAppliedUpdatedAtRef.current = scene.updatedAt ?? null;
    restoreUnsavedEdits();
  }, [scene, sceneId, loadScene, loadSceneTokens, sceneLoaded]);

  return { sceneLoaded, lastAppliedUpdatedAtRef };
}
