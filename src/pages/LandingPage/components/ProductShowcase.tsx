import { useState } from "react";
import { usePostHog } from "@posthog/react";
import { Eye, EyeOff, Flame, Laptop, Tv } from "lucide-react";
import { ANALYTICS_EVENTS } from "@/lib/analytics";
import { PlayerWindow } from "./PlayerWindow";
import { LightSlider } from "./LightSlider";

function Warden({ hidden }: { hidden: boolean }) {
  return (
    <svg aria-hidden="true" viewBox="0 0 80 80" width="100%" height="100%" fill="none"
      style={{ display: "block", filter: "drop-shadow(0 2px 4px #100000)" }}>
      <circle cx="40" cy="40" r="37" fill="#280f13" fillOpacity={hidden ? 0.62 : 1}
        stroke={hidden ? "#ffc5a0" : "#ff795b"} strokeDasharray={hidden ? "6 6" : undefined} strokeWidth="4" />
      <g opacity={hidden ? 0.69 : 1}>
        <path fill="#ff8669" d="M40 13 54 27Q62 27 64 16Q72 37 55 40L57 50 45 63 40 57 35 63 23 50 25 40Q8 37 16 16Q18 27 26 27Z"/>
        <path fill="#38151f" d="M40 20 46 35 57 32 49 48 43 49 40 56 37 49 31 48 23 32 34 35Z"/>
        <path fill="#fff1bd" d="M29 38 38 41 37 45 32 44ZM51 38 42 41 43 45 48 44Z" />
      </g>
    </svg>
  );
}

type Scene = { revealed: boolean; torch: number; portalOpen: boolean };

// Both captures share the same map coordinates. Magnify the bridge on the TV and
// keep the editor at its original scale so visitors can see the private tools.
function Screen({ dm = false, projected = false, revealed, torch, portalOpen }: Scene & { dm?: boolean; projected?: boolean }) {
  const view = dm ? "dm" : "player";
  return (
    <div className="bridge-frame" data-view={view} data-revealed={revealed}>
      <div className="bridge-map">
        <img
          width={1600} height={900} loading={projected ? "eager" : "lazy"} draggable={false}
          src={`/landing/temple-${view}-1600.webp`}
          srcSet={`/landing/temple-${view}-800.webp 800w, /landing/temple-${view}-1600.webp 1600w`}
          sizes={dm ? "(max-width: 760px) 100vw, 700px" : "1600px"}
          alt={dm ? "Lighting VTT editor with the Effects panel and the party on the bridge." : "The same bridge on the TV, without the editor."}
        />
        <div className="bridge-gate" data-open={portalOpen} />
        <div className="bridge-glow" style={{ transform: `translateX(${torch}%)` }} />
        {(dm || revealed) && (
          <div className="table-warden" role="img" aria-label={revealed ? "The bridge warden" : "The bridge warden, hidden from players"}>
            <Warden hidden={!revealed} />
            {!revealed && <EyeOff aria-hidden="true" className="table-warden-eye" />}
          </div>
        )}
      </div>
    </div>
  );
}

export function ProductShowcase({ portalOpen }: { portalOpen: boolean }) {
  const posthog = usePostHog();
  const [revealed, setRevealed] = useState(false);
  const [torch, setTorch] = useState(54);
  const scene = { revealed, torch, portalOpen };

  function toggleWarden() {
    if (!revealed) posthog.capture(ANALYTICS_EVENTS.LandingShowcaseChanged, { view: "warden" });
    setRevealed(!revealed);
  }

  return (
    <section className="table-wrap table-views" id="how-it-works" aria-labelledby="views-title">
      <div className="views-intro">
        <div>
          <p className="table-kicker"><Tv size={18} aria-hidden="true" /> One map, two screens</p>
          <h2 className="table-title" id="views-title">They see what <em>you reveal.</em></h2>
        </div>
        <p className="table-description">
          Move Player View onto your TV. The party sees the torchlight. You decide when they meet the warden.
        </p>
      </div>
      <div className="table-screens" data-revealed={revealed}>
        <figure>
          <figcaption>
            <Laptop size={19} aria-hidden="true" /> DM view
            <span className="warden-state" role="status">
              {revealed ? <Eye size={15} /> : <EyeOff size={15} />}
              {revealed ? "Warden visible" : "Warden hidden"}
            </span>
          </figcaption>
          <div className="table-display"><Screen dm {...scene} /></div>
        </figure>
        <div className="table-reveal">
          <label>
            <Flame aria-hidden="true" size={18} /> Move the torch
            <LightSlider min={36} max={64} step={0.25} value={torch}
              aria-valuetext={Math.round((torch - 36) / 28 * 100) + "% across the bridge"}
              onChange={setTorch} />
          </label>
          <button type="button" className="table-button" aria-controls="table-player" onClick={toggleWarden}>
            {revealed ? <EyeOff size={18} /> : <Eye size={18} />}
            {revealed ? "Hide the warden" : "Reveal the warden"}
          </button>
        </div>
        <figure id="table-player">
          <figcaption>
            <Tv size={19} aria-hidden="true" /> Player View
            <PlayerWindow source="bridge">
              <div style={{ width: "min(100vw, 177.77dvh)" }}><Screen projected {...scene} /></div>
            </PlayerWindow>
          </figcaption>
          <div className="table-display"><Screen {...scene} /></div>
        </figure>
      </div>
      <p className="table-note" role="status">
        <span>Lighting VTT screenshots with a live torch and warden.</span>
        <span>Move the window to your TV. Double-click the map for full screen.</span>
      </p>
    </section>
  );
}
