import { analyticsOperationGuard } from "@/lib/analyticsOperation";
import { getAnalyticsContext } from "@/lib/analyticsContext";
import { api } from "../../../convex/_generated/api";
import type { Id } from "../../../convex/_generated/dataModel";
import type { LightPreset, TokenInstance } from "@shared/index";
import { mergeItems, type ItemEdit } from "@shared/sceneEdits";
import { ConvexError } from "convex/values";
import { toast } from "sonner";

import { ANALYTICS_EVENTS, capture, errorCategory, toCountBucket } from "@/lib/analytics";
import { convexClient } from "@/lib/convex";
import { describeMutationError, mutationRetryAt } from "@/lib/effects/errors";
import { computeStateHash, listEdits } from "@/stores/lightStore/helpers";
import type { LightStoreApi, LightStoreState, TokenStoreApi } from "@/stores/lightStore/types";

const failureReason = (error: unknown) =>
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
      toast.error(`Preset not saved. ${failureReason(error)}`);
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
      toast.error(`Preset not deleted. ${failureReason(error)}`);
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
  unresolved: { hash: string }[];
  /** Tokens as sent, until the server's copy of those saves has come back. */
  sentTokens: TokenInstance[][];
  failed: boolean;
  /** The person knows that this tab does not show everything. */
  toldUnseen: boolean;
  /** The scene as last scheduled, until its save starts. */
  waiting: ReturnType<typeof readScene> | null;
  /** The scene's creator has left its page, so nothing shows its save status. */
  pageClosed: boolean;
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

/** Each window has one persister, which fills this in. */
let trackPage: (sceneId: string | null) => () => void = () => () => {};

/**
 * Tells autosave which scene the page shows to its creator. The returned function ends that and saves a waiting edit at once:
 * player moves stop reaching the stores when the page closes, so a later save could undo them.
 */
export const trackScenePage = (sceneId: string | null) => trackPage(sceneId);

/** Each window has one persister, which fills this in. */
let restoreEdits: () => void = () => {};

/** After loading a scene for its creator: brings back what this tab had not saved when it was reloaded. */
export const restoreUnsavedEdits = () => restoreEdits();

/** Per tab, so it survives a reload. Only a duplicated tab starts with a copy, and restoring that merges the same edits. */
const unsavedKey = (sceneId: string) => `lighting-vtt:unsaved-scene:v1:${sceneId}`;

type TokenMove = Pick<TokenInstance, "id" | "x" | "y">;

/** Each window has one persister, which fills this in. */
let acceptMoves: (moves: TokenMove[]) => void = () => {};

/** Shows token moves that came from the server. They are saved already, so by themselves they cause no save. */
export const acceptServerMoves = (moves: TokenMove[]) => acceptMoves(moves);

export const createScenePersister = (lightStore: LightStoreApi, tokenStore: TokenStoreApi) => {
  let persistTimer: ReturnType<typeof setTimeout> | null = null;
  let savedDisplayTimer: ReturnType<typeof setTimeout> | null = null;
  let session: SceneSession | null = null;
  /** When the server accepts saves again. Its limit counts all of the DM's scenes together, so this is not per scene. */
  let retryAt = 0;
  /** The last save sent or planned for each scene that was not opened again since. */
  const newestSaves = new Map<string, object>();

  /** What the server will hold once every save has its result; null when that is unknown. */
  const expectedHash = (owner: SceneSession) =>
    owner.inFlight ? owner.inFlight.hash : owner.unresolved.length ? null : owner.savedHash;

  /** What `hash` changes compared to anything of this tab that the server may have; undefined when that is unknown. */
  const editsSince = (owner: SceneSession, hash: string) =>
    owner.savedHash === null ? undefined : listEdits([owner.savedHash, ...owner.unresolved.map((save) => save.hash)], hash);

  /** Every change goes through here, so an earlier "saved" never replaces a newer status. */
  const setStatus = (saveStatus: LightStoreState["saveStatus"]) => {
    if (savedDisplayTimer) clearTimeout(savedDisplayTimer);
    savedDisplayTimer = saveStatus === "saved" ? setTimeout(() => setStatus("idle"), SAVED_DISPLAY_DURATION) : null;
    lightStore.setState({ saveStatus });
  };

  /** `owner` may have left the stores by the time a result arrives; then only its own state changes. */
  const send = (owner: SceneSession, scene: ReturnType<typeof readScene>) => {
    const save = { hash: hashScene(scene) };
    // Another tab or device may have saved the same scene since, so the server only takes over what changed here.
    const edits = editsSince(owner, save.hash);
    owner.inFlight = save;
    owner.unresolved.push(save);
    owner.sentTokens.push(scene.tokens);
    newestSaves.set(owner.sceneId, save);
    if (session === owner) setStatus("saving");

    const { context } = owner;
    const measurableSave = analyticsOperationGuard();
    const measurable = () => measurableSave() && session === owner && getAnalyticsContext().scene_visit_id === context.scene_visit_id;
    const properties = { ...context, scene_id: owner.sceneId, role: "gm" };
    convexClient
      .mutation(api.scenes.update, { ...scene, edits })
      .then((unseen) => {
        owner.unresolved = owner.unresolved.filter((other) => other !== save);
        owner.savedHash = save.hash;
        if (unseen && !owner.toldUnseen && session === owner) {
          owner.toldUnseen = true;
          toast.info("This scene was also changed in another tab or on another device. Those changes are saved too. Reload this page to see them.", { duration: Infinity });
        }
        if (measurable() && !owner.trackedEdit) owner.trackedEdit = capture(ANALYTICS_EVENTS.SceneEditPersisted, properties);
        if (owner.inFlight !== save) return;
        owner.inFlight = null;
        owner.failed = false;
        // Kept when the page was hidden or about to close; a later reload must not bring it back.
        if (!owner.waiting) globalThis.sessionStorage?.removeItem(unsavedKey(owner.sceneId));
        if (measurable() && owner.trackedFailure) capture(ANALYTICS_EVENTS.SceneAutosaveRecovered, properties);
        owner.trackedFailure = false;
        if (session === owner) setStatus("saved");
      })
      .catch((error) => {
        owner.unresolved = owner.unresolved.filter((other) => other !== save);
        console.error("Auto-save failed:", error);
        // A newer save carries this one's changes and decides the status.
        if (owner.inFlight !== save) return;
        owner.inFlight = null;
        const retry = mutationRetryAt(error);
        if (retry !== null) {
          retryAt = retry;
          if (session === owner) schedulePersist();
          else if (newestSaves.get(owner.sceneId) === save) sendWhenAllowed(owner, scene);
          return;
        }
        owner.failed = true;
        if (measurable() && !owner.trackedFailure) {
          capture(ANALYTICS_EVENTS.SceneAutosaveFailed, { ...properties, error_category: errorCategory(error) });
          owner.trackedFailure = true;
        }
        if (session === owner) setStatus("error");
        if (owner.pageClosed) {
          toast.error(`Your last changes to the previous scene were not saved. ${failureReason(error)}`, { id: SAVE_ERROR_TOAST });
        } else if (error instanceof ConvexError) {
          // Expected rejections explain what to change; the next edit saves again.
          toast.error(describeMutationError(error), { id: SAVE_ERROR_TOAST });
        }
      });
  };

  /** Sends the last state of a scene that was left, unless that scene is opened or saved again during the wait. */
  const sendWhenAllowed = (owner: SceneSession, scene: ReturnType<typeof readScene>) => {
    const wait = retryAt - Date.now();
    if (wait <= 0) {
      send(owner, scene);
      return;
    }
    const plan = {};
    newestSaves.set(owner.sceneId, plan);
    setTimeout(() => { if (newestSaves.get(owner.sceneId) === plan) send(owner, scene); }, wait);
  };

  /** The stores no longer hold this scene as its creator sees it. */
  const leave = (left: SceneSession, nextSceneId: string | null) => {
    if (persistTimer) clearTimeout(persistTimer);
    session = null;
    setStatus("idle");
    // Losing the creator's view of the same scene means signing out, and only the creator can save.
    if (!left.waiting || nextSceneId === left.sceneId) return;
    if (hashScene(left.waiting) !== expectedHash(left)) sendWhenAllowed(left, left.waiting);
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
    if (lightStore.getState().saveStatus !== "saved") setStatus("idle");
    owner.failed = owner.trackedFailure = false;
  };

  const saveAfter = (owner: SceneSession, pause: number) => {
    if (persistTimer) clearTimeout(persistTimer);
    persistTimer = setTimeout(() => saveCurrent(owner), Math.max(pause, retryAt - Date.now()));
  };

  /** Saves a waiting edit now, or as soon as the server accepts saves again. */
  const saveWaiting = () => {
    if (!session?.waiting) return;
    if (persistTimer) clearTimeout(persistTimer);
    if (retryAt > Date.now()) saveAfter(session, 0);
    else saveCurrent(session);
  };

  /** The page may be about to close, and a save sent this late often does not arrive. True when something is not saved yet. */
  const keepUnsaved = () => {
    saveWaiting();
    if (!session) return false;
    const { sceneId, creatorId } = session;
    if (lightStore.getState().sceneId !== sceneId || lightStore.getState().creatorId !== creatorId) return false;
    const scene = readScene(sceneId, creatorId, lightStore, tokenStore);
    const edits = editsSince(session, hashScene(scene));
    if (!edits?.length) {
      globalThis.sessionStorage?.removeItem(unsavedKey(sceneId));
      return false;
    }
    try {
      sessionStorage.setItem(unsavedKey(sceneId), JSON.stringify({ ...scene, edits }));
    } catch (error) {
      console.warn("Could not keep unsaved changes for a reload:", error);
    }
    return true;
  };

  const schedulePersist = () => {
    const { sceneId, creatorId, initialStateHash } = lightStore.getState();
    if (session && (session.sceneId !== sceneId || session.creatorId !== creatorId)) leave(session, sceneId);
    if (!sceneId || !creatorId) return;

    const context = getAnalyticsContext();
    // The server's copy was just loaded, so an older save must not be sent over it.
    if (!session) newestSaves.delete(sceneId);
    const owner = session ??= {
      sceneId, creatorId, pageClosed: false, savedHash: initialStateHash, inFlight: null, unresolved: [], sentTokens: [], failed: false, toldUnseen: false, waiting: null, context, trackedEdit: false, trackedFailure: false,
    };
    // Retries can be scheduled from another page or scene, which is not a visit to this one.
    if (context.scene_id === sceneId && context.scene_visit_id && context.scene_visit_id !== owner.context.scene_visit_id) {
      owner.context = context;
      owner.trackedEdit = owner.trackedFailure = false;
    }
    owner.waiting = readScene(sceneId, creatorId, lightStore, tokenStore);

    saveAfter(owner, owner.pageClosed ? 0 : DEBOUNCE_DELAY);
  };

  acceptMoves = (moves) => {
    // Loading a scene for its creator always starts a session.
    const owner = session;
    if (!owner) return;
    // The DM's own save coming back is older than what the DM did since, and than a player move it overwrote.
    const sent = owner.sentTokens.flat();
    const news = moves.filter((move) => !sent.some(({ id, x, y }) => id === move.id && x === move.x && y === move.y));
    if (!owner.unresolved.length) owner.sentTokens = [];
    if (news.length === 0) return;

    const current = () => hashScene(readScene(owner.sceneId, owner.creatorId, lightStore, tokenStore));
    // With an edit waiting or a save on its way, the next save must still happen. It includes these moves.
    const allSaved = !owner.inFlight && current() === expectedHash(owner);
    for (const { id, x, y } of news) tokenStore.getState().updateTokenInstance(id, { x, y });
    if (allSaved) owner.savedHash = current();
  };

  trackPage = (sceneId) => {
    if (session?.sceneId === sceneId) session.pageClosed = false;
    return () => {
      if (session?.sceneId !== sceneId) return;
      session.pageClosed = true;
      saveWaiting();
    };
  };

  restoreEdits = () => {
    if (!session) return;
    const { sceneId, creatorId } = session;
    if (lightStore.getState().sceneId !== sceneId || lightStore.getState().creatorId !== creatorId) return;
    try {
      const kept = sessionStorage.getItem(unsavedKey(sceneId));
      if (!kept) return;
      // First, so content that cannot be shown does not come back on every reload.
      sessionStorage.removeItem(unsavedKey(sceneId));
      const { edits, ...unsaved } = JSON.parse(kept) as ReturnType<typeof readScene> & { edits: ItemEdit[] };
      if (unsaved.creatorId !== creatorId) return;
      const loaded = readScene(sceneId, creatorId, lightStore, tokenStore);
      lightStore.setState({
        lights: mergeItems(loaded.lights, unsaved.lights, edits).items,
        mirrors: mergeItems(loaded.mirrors, unsaved.mirrors, edits).items,
        effects: mergeItems(loaded.effects, unsaved.effects, edits).items,
      });
      tokenStore.getState().applySyncedTokens(
        mergeItems(loaded.tokenTemplates, unsaved.tokenTemplates, edits).items,
        mergeItems(loaded.tokens, unsaved.tokens, edits).items,
      );
    } catch (error) {
      console.warn("Could not restore unsaved changes:", error);
    }
  };

  globalThis.addEventListener?.("beforeunload", (event) => {
    if (keepUnsaved()) event.preventDefault();
  });
  // Phones hide, reload and close pages without that event.
  globalThis.addEventListener?.("pagehide", keepUnsaved);
  globalThis.addEventListener?.("visibilitychange", () => {
    if (document.visibilityState === "hidden") keepUnsaved();
  });
  return schedulePersist;
};
