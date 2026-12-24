import { analyticsOperationGuard } from "@/lib/analyticsOperation";
import { getAnalyticsContext } from "@/lib/analyticsContext";
import { api } from "../../../convex/_generated/api";
import type { Id } from "../../../convex/_generated/dataModel";
import type { LightPreset } from "@shared/index";
import { ConvexError } from "convex/values";
import { toast } from "sonner";

import { ANALYTICS_EVENTS, capture, errorCategory, toCountBucket } from "@/lib/analytics";
import { convexClient } from "@/lib/convex";
import { describeMutationError, mutationRetryAt } from "@/lib/effects/errors";
import { computeStateHash } from "@/stores/lightStore/helpers";
import type { LightStoreApi, LightStoreState, TokenStoreApi } from "@/stores/lightStore/types";

const presetFailureReason = (error: unknown) =>
  error instanceof ConvexError ? describeMutationError(error) : "Check your connection and try again.";

export const persistPreset = (sceneId: string, creatorId: string, preset: LightPreset, operation: "new" | "update", count: number, onAnswer?: (saved: boolean) => void): void => {
  const measurable = analyticsOperationGuard();
  convexClient
    .mutation(api.scenes.savePreset, {
      id: sceneId as Id<"scenes">,
      creatorId,
      preset,
    })
    .then(() => {
      onAnswer?.(true);
      if (measurable()) capture(operation === "new" ? ANALYTICS_EVENTS.PresetSavedNew : ANALYTICS_EVENTS.PresetUpdatedCurrent, { scene_id: sceneId, role: "gm", preset_count_bucket: toCountBucket(count) });
    })
    .catch((error) => {
      onAnswer?.(false);
      if (measurable()) capture(ANALYTICS_EVENTS.PresetMutationFailed, { scene_id: sceneId, role: "gm", operation, error_category: errorCategory(error) });
      console.error("Failed to persist preset:", error);
      toast.error(`Preset not saved. ${presetFailureReason(error)}`);
    });
};

export const removePersistedPreset = (
  sceneId: string,
  creatorId: string,
  presetId: string,
  onAnswer?: (saved: boolean) => void,
): void => {
  const measurable = analyticsOperationGuard();
  convexClient
    .mutation(api.scenes.deletePreset, {
      id: sceneId as Id<"scenes">,
      creatorId,
      presetId,
    })
    .then(() => {
      onAnswer?.(true);
      if (measurable()) capture(ANALYTICS_EVENTS.PresetDeleted, { scene_id: sceneId, role: "gm" });
    })
    .catch((error) => {
      onAnswer?.(false);
      if (measurable()) capture(ANALYTICS_EVENTS.PresetMutationFailed, { scene_id: sceneId, role: "gm", operation: "delete", error_category: errorCategory(error) });
      console.error("Failed to delete preset:", error);
      toast.error(`Preset not deleted. ${presetFailureReason(error)}`);
    });
};

const DEBOUNCE_DELAY = 2000;
const SAVED_DISPLAY_DURATION = 2000;
const SAVE_ERROR_TOAST = "scene-save";

export const createScenePersister = (lightStore: LightStoreApi, tokenStore: TokenStoreApi) => {
  let persistTimer: ReturnType<typeof setTimeout> | null = null;
  let savedDisplayTimer: ReturnType<typeof setTimeout> | null = null;
  let lastPersistedHash: string | null = null;
  let lastScene: string | null = null;
  let lastVisit: string | number | boolean | null | undefined;
  let trackedEdit = false;
  let failed = false;
  /** When a rate-limited save may be sent again; 0 when none is waiting. */
  let retryAt = 0;
  /** The newest save that has no result yet. */
  let inFlight: { hash: string } | null = null;

  /** Every change goes through here, so an earlier "saved" never replaces a newer status. */
  const setStatus = (saveStatus: LightStoreState["saveStatus"]) => {
    if (savedDisplayTimer) clearTimeout(savedDisplayTimer);
    savedDisplayTimer = saveStatus === "saved" ? setTimeout(() => setStatus("idle"), SAVED_DISPLAY_DURATION) : null;
    lightStore.setState({ saveStatus });
  };

  const schedulePersist = () => {
    const state = lightStore.getState();
    if (!state.sceneId || !state.creatorId) {
      // A returning creator starts over from the scene loaded then.
      if (lastScene !== null) lightStore.setState({ saveStatus: "idle" });
      lastScene = null;
      return;
    }

    if (persistTimer) {
      clearTimeout(persistTimer);
    }

    const { sceneId, creatorId } = state;
    const context = getAnalyticsContext();
    if (lastScene !== sceneId || lastVisit !== context.scene_visit_id) { lastScene = sceneId; lastVisit = context.scene_visit_id; lastPersistedHash = null; trackedEdit = false; failed = false; inFlight = null; setStatus("idle"); }

    persistTimer = setTimeout(() => {
      const current = lightStore.getState();
      if (current.sceneId !== sceneId || current.creatorId !== creatorId || getAnalyticsContext().scene_visit_id !== context.scene_visit_id) return;
      const currentTokens = tokenStore.getState();
      const currentHash = computeStateHash(
        current.lights,
        current.mirrors,
        current.effects,
        currentTokens.tokenTemplates,
        currentTokens.tokens,
      );

      // A save on its way reports its own result; undoing it must be sent as well.
      if (inFlight) {
        if (currentHash === inFlight.hash) return;
      } else if (currentHash === (lastPersistedHash ?? current.initialStateHash)) {
        if (retryAt || failed) setStatus("idle");
        retryAt = 0;
        failed = false;
        return;
      }

      const save = { hash: currentHash };
      inFlight = save;
      setStatus("saving");

      const measurableSave = analyticsOperationGuard();
      convexClient
        .mutation(api.scenes.update, {
          id: sceneId as Id<"scenes">,
          creatorId,
          lights: current.lights,
          mirrors: current.mirrors,
          effects: current.effects,
          tokenTemplates: currentTokens.tokenTemplates,
          tokens: currentTokens.tokens,
        })
        .then(() => {
          if (lightStore.getState().creatorId !== creatorId) return;
          if (lightStore.getState().sceneId !== sceneId || getAnalyticsContext().scene_visit_id !== context.scene_visit_id) return;
          if (measurableSave() && !trackedEdit) trackedEdit = capture(ANALYTICS_EVENTS.SceneEditPersisted, { ...context, scene_id: sceneId, role: "gm" });
          lastPersistedHash = currentHash;
          if (inFlight !== save) {
            // A rejection can overtake this result, so an undo made since then may still need sending.
            if (!inFlight && !failed) schedulePersist();
            return;
          }
          inFlight = null;
          if (measurableSave() && failed) capture(ANALYTICS_EVENTS.SceneAutosaveRecovered, { ...context, scene_id: sceneId, role: "gm" });
          failed = false;
          retryAt = 0;
          setStatus("saved");
        })
        .catch((error) => {
          console.error("Auto-save failed:", error);
          if (lightStore.getState().creatorId !== creatorId) return;
          if (lightStore.getState().sceneId !== sceneId || getAnalyticsContext().scene_visit_id !== context.scene_visit_id) return;
          // A newer save carries this one's changes and decides the status.
          if (inFlight !== save) return;
          inFlight = null;
          const retry = mutationRetryAt(error);
          if (retry !== null) {
            retryAt = retry;
            schedulePersist();
            return;
          }
          if (measurableSave() && !failed) capture(ANALYTICS_EVENTS.SceneAutosaveFailed, { ...context, scene_id: sceneId, role: "gm", error_category: errorCategory(error) });
          failed = true;
          setStatus("error");
          // Expected rejections explain what to change; the next edit saves again.
          if (error instanceof ConvexError) toast.error(describeMutationError(error), { id: SAVE_ERROR_TOAST });
        });
    }, Math.max(DEBOUNCE_DELAY, retryAt - Date.now()));
  };
  return schedulePersist;
};
