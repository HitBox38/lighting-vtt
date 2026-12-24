import { useEffect, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { usePostHog } from "@posthog/react";
import { AppWindow, Tv, X } from "lucide-react";
import { ANALYTICS_EVENTS } from "@/lib/analytics";
import { draftKey } from "../sceneDraft/storage";
import playerStyles from "./player.css?inline";
import "./player.css";

type Props = { source: "bridge" | "map"; children: ReactNode };

/** A separate document with only the projection. No controls, network sync or serialization. */
export function PlayerWindow({ source, children }: Props) {
  const [player, setPlayer] = useState<Window | null>(null);
  const [blocked, setBlocked] = useState(false);
  const posthog = usePostHog();
  const bridge = source === "bridge";
  const Icon = player ? X : bridge ? AppWindow : Tv;

  useEffect(() => {
    if (!player) return;
    const close = () => player.close();
    const closed = () => setPlayer(null);
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !player.document.fullscreenElement) close();
    };
    const fullscreen = () => {
      const doc = player.document;
      if (!doc.fullscreenEnabled) return;
      const request = doc.fullscreenElement ? doc.exitFullscreen() : doc.documentElement.requestFullscreen();
      void request.catch(() => { /* Windowed playback is still available. */ });
    };
    window.addEventListener("pagehide", close);
    player.addEventListener("pagehide", closed);
    player.addEventListener("keydown", escape);
    player.addEventListener("dblclick", fullscreen);
    return () => {
      window.removeEventListener("pagehide", close);
      player.removeEventListener("pagehide", closed);
      player.removeEventListener("keydown", escape);
      player.removeEventListener("dblclick", fullscreen);
      close();
    };
  }, [player]);

  function toggle() {
    if (player && !player.closed) {
      setPlayer(null);
      return;
    }
    const popup = window.open("", "_blank", "popup,width=960,height=540");
    setBlocked(!popup);
    if (!popup) return;
    // A same-origin popup inherits a snapshot of the opener's session storage.
    try { popup.sessionStorage.removeItem(draftKey); } catch { /* Optional storage is unavailable. */ }
    const doc = popup.document;
    doc.title = "Player View · Lighting VTT";
    doc.documentElement.lang = "en";
    doc.body.style.cssText = "margin:0;background:#080808;display:grid;height:100dvh;place-items:center;overflow:hidden";
    const style = doc.createElement("style");
    style.textContent = playerStyles;
    doc.head.append(style);
    setPlayer(popup);
    posthog.capture(ANALYTICS_EVENTS.LandingShowcaseChanged, { view: "player", placement: source });
  }

  return (
    <>
      <button type="button" onClick={toggle} className="table-text-button" aria-pressed={!!player}>
        <Icon size={16} aria-hidden="true" />
        {bridge ? player ? "Close window" : "Open in a window" : player ? "Close Player View" : "Open Player View"}
      </button>
      {blocked && <span className="popup-blocked" role="alert">Allow pop-ups to open Player View.</span>}
      {player && !bridge && <span className="player-hint" role="status">Move the window to your TV. Double-click the map for full screen.</span>}
      {player && createPortal(children, player.document.body)}
    </>
  );
}
