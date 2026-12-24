import { useEffect } from "react";

import { trackScenePage } from "@/stores/lightStore/persistScene";

/** Saves a waiting edit as soon as the creator leaves the scene, also when the next scene is still loading. */
export function useAutosavePage(sceneId: string | null, isShownToCreator: boolean) {
  const shownSceneId = isShownToCreator ? sceneId : null;
  useEffect(() => trackScenePage(shownSceneId), [shownSceneId]);
}
