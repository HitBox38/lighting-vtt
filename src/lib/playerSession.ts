import { GUEST_PLAYER_TOKEN_BYTES, GUEST_REJOIN_MS, isGuestPlayerToken } from "@shared/playerSession";

const storageKey = (sceneId: string, playerId: string) =>
  `lighting-vtt:guest-player:v1:${JSON.stringify([sceneId, playerId])}`;
const storageError = "Guest sessions need browser session storage. Enable it and rejoin using the invite link.";

export function createGuestPlayerToken(): string {
  try {
    const probeKey = "lighting-vtt:guest-player:storage-check";
    sessionStorage.setItem(probeKey, "");
    sessionStorage.removeItem(probeKey);
  } catch {
    throw new Error(storageError);
  }
  const bytes = crypto.getRandomValues(new Uint8Array(GUEST_PLAYER_TOKEN_BYTES));
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

/** Keep credentials in this tab across refreshes; never put them in URLs or shared scene state. */
export function saveGuestPlayerToken(sceneId: string, playerId: string, token: string): void {
  if (!isGuestPlayerToken(token)) throw new Error("Invalid guest session");
  try {
    sessionStorage.setItem(storageKey(sceneId, playerId), token);
  } catch {
    throw new Error(storageError);
  }
}

export function readGuestPlayerToken(sceneId: string, playerId: string): string | undefined {
  try {
    const token = sessionStorage.getItem(storageKey(sceneId, playerId));
    return isGuestPlayerToken(token) ? token : undefined;
  } catch {
    return undefined;
  }
}

// Opt-in recovery only. A scene URL never reads this key or carries either credential.
const rejoinKey = (sceneId: string) => "lighting-vtt:guest-rejoin:v1:" + sceneId;

export function rememberGuestSeat(sceneId: string, playerId: string, rememberToken: string): boolean {
  try {
    localStorage.setItem(rejoinKey(sceneId), JSON.stringify({
      playerId, rememberToken, expiresAt: Date.now() + GUEST_REJOIN_MS,
    }));
    return true;
  } catch {
    return false;
  }
}

export function readGuestSeat(sceneId: string): { playerId: string; rememberToken: string; expiresAt: number } | undefined {
  try {
    const key = rejoinKey(sceneId);
    const raw = localStorage.getItem(key);
    if (!raw) return;
    const seat = JSON.parse(raw);
    if (typeof seat?.playerId === "string" && seat.playerId && isGuestPlayerToken(seat.rememberToken)
      && typeof seat.expiresAt === "number" && seat.expiresAt > Date.now()) {
      return { playerId: seat.playerId, rememberToken: seat.rememberToken, expiresAt: seat.expiresAt };
    }
  } catch {
    // A shared or restricted browser may not allow persistent storage.
    return;
  }
}

export function forgetGuestSeat(sceneId: string) {
  try {
    localStorage.removeItem(rejoinKey(sceneId));
  } catch {
    // The guest can still join in the current tab.
  }
}

/** Run outside render. The server enforces expiry even when the browser is closed. */
export function clearExpiredGuestSeat(sceneId: string) {
  if (!readGuestSeat(sceneId)) forgetGuestSeat(sceneId);
}
