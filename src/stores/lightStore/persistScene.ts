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

/** Autosave state of one scene for as long as it stays in the stores, also while another page is open. */
interface SceneSession {
  sceneId: string;
  creatorId: string;
  /** What the server holds, as far as known. */
  savedHash: string | null;
  /** The newest save that has no result yet. */
  inFlight: { hash: string } | null;
  /** All saves without a result; until they settle, `savedHash` can still change. */
  unresolved: number;
  failed: boolean;
  /** The scene as last scheduled, until its save starts. */
  waiting: ReturnType<typeof readScene> | null;
  /** Analytics count per visit; saving does not depend on it. */
  context: ReturnType<typeof getAnalyticsContext>;
  trackedEdit: boolean;
  trackedFailure: boolean;
}

/** Store updates replace these arrays, so the result keeps describing this moment. */
const readScene = (sceneId: string, creatorId: string, lightStore: LightStoreApi, tokenStore: TokenStoreApi) => {
  const { lights, mirrors, effects } = lightStore.getState();
  const { tokenTemplates, tokens } = tokenStore.getState();
  return { id: sceneId as Id<"scenes">, creatorId, lights, mirrors, effects, tokenTemplates, tokens };
};

const hashScene = (scene: ReturnType<typeof readScene>) =>
  computeStateHash(scene.lights, scene.mirrors, scene.effects, scene.tokenTemplates, scene.tokens);

let sendWaitingEdit = () => {};

/** Saves an edit without the usual pause. Player moves stop reaching the stores once the scene page closes, so a later save could undo them. */
export const saveWaitingEdit = () => sendWaitingEdit();

export const createScenePersister = (lightStore: LightStoreApi, tokenStore: TokenStoreApi) => {
  let persistTimer: ReturnType<typeof setTimeout> | null = null;
  let savedDisplayTimer: ReturnType<typeof setTimeout> | null = null;
  let session: SceneSession | null = null;
  /** When a rate-limited save may be sent again; 0 when none is waiting. */
  let retryAt = 0;
  /** The last save sent for each scene, across sessions. */
  const newestSaves = new Map<string, object>();

  /** What the server will hold once every save has its result; null when that is unknown. */
  const expectedHash = (owner: SceneSession) =>
    owner.inFlight ? owner.inFlight.hash : owner.unresolved ? null : owner.savedHash;

  /** Every change goes through here, so an earlier "saved" never replaces a newer status. */
  const setStatus = (saveStatus: LightStoreState["saveStatus"]) => {
    if (savedDisplayTimer) clearTimeout(savedDisplayTimer);
    savedDisplayTimer = saveStatus === "saved" ? setTimeout(() => setStatus("idle"), SAVED_DISPLAY_DURATION) : null;
    lightStore.setState({ saveStatus });
  };

  /** `owner` may have left the stores by the time a result arrives; then only its own state changes. */
  const send = (owner: SceneSession, scene: ReturnType<typeof readScene>) => {
    const save = { hash: hashScene(scene) };
    owner.inFlight = save;
    owner.unresolved++;
    newestSaves.set(owner.sceneId, save);
    if (session === owner) setStatus("saving");

    const { context } = owner;
    const measurableSave = analyticsOperationGuard();
    const measurable = () => measurableSave() && session === owner && getAnalyticsContext().scene_visit_id === context.scene_visit_id;
    const properties = { ...context, scene_id: owner.sceneId, role: "gm" };
    convexClient
      .mutation(api.scenes.update, scene)
      .then(() => {
        owner.unresolved--;
        owner.savedHash = save.hash;
        if (measurable() && !owner.trackedEdit) owner.trackedEdit = capture(ANALYTICS_EVENTS.SceneEditPersisted, properties);
        if (owner.inFlight !== save) return;
        owner.inFlight = null;
        owner.failed = false;
        if (measurable() && owner.trackedFailure) capture(ANALYTICS_EVENTS.SceneAutosaveRecovered, properties);
        owner.trackedFailure = false;
        if (session !== owner) return;
        retryAt = 0;
        setStatus("saved");
      })
      .catch((error) => {
        owner.unresolved--;
        console.error("Auto-save failed:", error);
        // A newer save carries this one's changes and decides the status.
        if (owner.inFlight !== save) return;
        owner.inFlight = null;
        const retry = mutationRetryAt(error);
        if (retry !== null) {
          if (session === owner) {
            retryAt = retry;
            schedulePersist();
          } else {
            // If the scene was opened or saved again meanwhile, its newer state must not be replaced.
            setTimeout(() => {
              if (session?.sceneId !== owner.sceneId && newestSaves.get(owner.sceneId) === save) send(owner, scene);
            }, retry - Date.now());
          }
          return;
        }
        owner.failed = true;
        if (measurable() && !owner.trackedFailure) {
          capture(ANALYTICS_EVENTS.SceneAutosaveFailed, { ...properties, error_category: errorCategory(error) });
          owner.trackedFailure = true;
        }
        if (session === owner) setStatus("error");
        // Expected rejections explain what to change; the next edit saves again.
        if (error instanceof ConvexError) {
          const reason = describeMutationError(error);
          toast.error(session === owner ? reason : `Your last changes to the previous scene were not saved. ${reason}`, { id: SAVE_ERROR_TOAST });
        }
      });
  };

  /** The stores no longer hold this scene as its creator sees it. */
  const leave = (left: SceneSession, nextSceneId: string | null) => {
    if (persistTimer) clearTimeout(persistTimer);
    session = null;
    setStatus("idle");
    // Losing the creator's view of the same scene means signing out, and only the creator can save.
    if (!left.waiting || nextSceneId === left.sceneId) return;
    if (hashScene(left.waiting) !== expectedHash(left)) send(left, left.waiting);
  };

  const saveCurrent = (owner: SceneSession) => {
    const { sceneId, creatorId } = lightStore.getState();
    if (session !== owner || owner.sceneId !== sceneId || owner.creatorId !== creatorId) return;
    owner.waiting = null;
    const scene = readScene(sceneId, creatorId, lightStore, tokenStore);
    if (hashScene(scene) !== expectedHash(owner)) {
      send(owner, scene);
      return;
    }
    // A save on its way reports its own result.
    if (owner.inFlight) return;
    if (retryAt || owner.failed) setStatus("idle");
    retryAt = 0;
    owner.failed = owner.trackedFailure = false;
  };

  const schedulePersist = () => {
    const { sceneId, creatorId, initialStateHash } = lightStore.getState();
    if (session && (session.sceneId !== sceneId || session.creatorId !== creatorId)) leave(session, sceneId);
    if (!sceneId || !creatorId) return;

    const context = getAnalyticsContext();
    const owner = session ??= {
      sceneId, creatorId, savedHash: initialStateHash, inFlight: null, unresolved: 0, failed: false, waiting: null, context, trackedEdit: false, trackedFailure: false,
    };
    // Retries can be scheduled from another page, which is not a visit to this scene.
    if (context.scene_visit_id && context.scene_visit_id !== owner.context.scene_visit_id) {
      owner.context = context;
      owner.trackedEdit = owner.trackedFailure = false;
    }
    owner.waiting = readScene(sceneId, creatorId, lightStore, tokenStore);

    if (persistTimer) clearTimeout(persistTimer);
    persistTimer = setTimeout(() => saveCurrent(owner), Math.max(DEBOUNCE_DELAY, retryAt - Date.now()));
  };

  sendWaitingEdit = () => {
    // A rate-limited save keeps its own wait.
    if (!session?.waiting || retryAt > Date.now()) return;
    if (persistTimer) clearTimeout(persistTimer);
    saveCurrent(session);
  };
  return schedulePersist;
};
