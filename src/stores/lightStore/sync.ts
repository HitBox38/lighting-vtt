import {
  broadcastState,
  requestState,
  subscribeToStateRequests,
  subscribeToStateUpdates,
  type SceneSyncState,
} from "@/lib/windowSync";
import { createScenePersister } from "@/stores/lightStore/persistScene";
import type { LightStoreApi, TokenStoreApi } from "@/stores/lightStore/types";

const getCombinedSyncState = (lightStore: LightStoreApi, tokenStore: TokenStoreApi): SceneSyncState => {
  const lightState = lightStore.getState();
  const tokenState = tokenStore.getState();
  return {
    // A guest's tab only has the player's part of the scene, so it never speaks for it.
    sceneId: lightState.creatorId ? lightState.sceneId : null,
    lights: lightState.lights,
    mirrors: lightState.mirrors,
    effects: lightState.effects,
    tokenTemplates: tokenState.tokenTemplates,
    tokens: tokenState.tokens,
    activePresetId: lightState.activePresetId,
  };
};

export const registerGmSync = (lightStore: LightStoreApi, tokenStore: TokenStoreApi): void => {
  const schedulePersist = createScenePersister(lightStore, tokenStore);

  lightStore.subscribe((state, prevState) => {
    if (
      state.lights !== prevState.lights ||
      state.mirrors !== prevState.mirrors ||
      state.effects !== prevState.effects
    ) {
      broadcastState(getCombinedSyncState(lightStore, tokenStore));
      schedulePersist();
      return;
    }
    // Presets count toward the scene's size, so removing one can make room for edits that were refused.
    if (state.presets !== prevState.presets && state.saveStatus === "error") {
      schedulePersist();
    }
    if (state.activePresetId !== prevState.activePresetId) {
      broadcastState(getCombinedSyncState(lightStore, tokenStore));
    }
  });

  tokenStore.subscribe((state, prevState) => {
    if (state.tokenTemplates !== prevState.tokenTemplates || state.tokens !== prevState.tokens) {
      broadcastState(getCombinedSyncState(lightStore, tokenStore));
      schedulePersist();
    }
  });

  subscribeToStateRequests(() => getCombinedSyncState(lightStore, tokenStore));

  if (typeof window !== "undefined") {
    setTimeout(() => {
      broadcastState(getCombinedSyncState(lightStore, tokenStore));
    }, 100);
  }
};

export const registerPlayerSync = (lightStore: LightStoreApi): void => {
  subscribeToStateUpdates(({ sceneId, ...syncedState }) => {
    if (sceneId !== lightStore.getState().sceneId) return;
    lightStore.getState()._applySyncedState(syncedState);
  });

  if (typeof window !== "undefined") {
    requestState();
  }
};
