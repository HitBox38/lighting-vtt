import type { Light, Mirror, TokenInstance, TokenTemplate } from "@shared/index";
import type { EffectInstance } from "@shared/effects";

const CHANNEL_NAME = "lighting-vtt-sync";

export interface SyncState {
  lights: Light[];
  mirrors: Mirror[];
  effects: EffectInstance[];
  tokenTemplates: TokenTemplate[];
  tokens: TokenInstance[];
  activePresetId: string | null;
}

/** Every scene tab in the browser shares one channel, so each state says which scene it shows. */
export interface SceneSyncState extends SyncState {
  sceneId: string | null;
}

export interface SyncMessage {
  type: "state-update";
  state: SceneSyncState;
}

let channel: BroadcastChannel | null = null;

function getChannel(): BroadcastChannel {
  if (!channel) {
    channel = new BroadcastChannel(CHANNEL_NAME);
  }
  return channel;
}

/**
 * Broadcast state changes to other windows (GM only)
 */
export function broadcastState(state: SceneSyncState): void {
  const message: SyncMessage = {
    type: "state-update",
    state,
  };
  getChannel().postMessage(message);
}

/**
 * Subscribe to state updates from GM window (player windows only)
 */
export function subscribeToStateUpdates(callback: (state: SceneSyncState) => void): () => void {
  const ch = getChannel();

  const handleMessage = (event: MessageEvent<SyncMessage>) => {
    // Tabs still running an older version also post requests, which carry no state.
    if (event.data.type === "state-update") {
      callback(event.data.state);
    }
  };

  ch.addEventListener("message", handleMessage);

  return () => {
    ch.removeEventListener("message", handleMessage);
  };
}
