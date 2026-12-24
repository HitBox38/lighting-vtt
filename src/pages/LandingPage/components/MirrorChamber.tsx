import { useRef, useState, type PointerEvent } from "react";
import { ArrowUpRight, Eclipse, RotateCcw } from "lucide-react";
import { Link } from "react-router-dom";
import { usePostHog } from "@posthog/react";
import { ANALYTICS_EVENTS } from "@/lib/analytics";
import { pivot, reflectAt, seal, source } from "./mirror";
import { LightSlider } from "./LightSlider";

const initial = -34;

export function MirrorChamber() {
  const [angle, setAngle] = useState(initial);
  const { end, hit } = reflectAt(angle);
  const path = `M${source.x} ${source.y}H${pivot.x}L${end.x} ${end.y}`;
  const posthog = usePostHog();
  const solved = useRef(false);
  function rotate(degrees: number) {
    setAngle(degrees);
    if (!solved.current && reflectAt(degrees).hit) {
      solved.current = true;
      posthog.capture(ANALYTICS_EVENTS.LandingShowcaseChanged, { view: "mirror_solved" });
    }
  }
  function turn(event: PointerEvent<SVGCircleElement>) {
    if (!event.currentTarget.hasPointerCapture(event.pointerId)) return;
    const { left, top, width, height } = event.currentTarget.getBoundingClientRect();
    const dx = event.clientX - left - width / 2;
    const dy = event.clientY - top - height / 2;
    if (Math.hypot(dx, dy) < 6) return;
    const degrees = Math.round(Math.atan(dy / dx) * 180 / Math.PI);
    rotate(Math.max(-58, Math.min(-2, degrees)));
  }

  return (
    <section className="silver-hall" aria-labelledby="mirror-title" id="mirror">
      <div className="silver-threshold" aria-hidden="true">
        <svg viewBox="-125 -34 250 68" fill="none" stroke="currentColor">
          <path d="M-125 0H-47L-39 -4H-20M125 0H47L39 -4H20M-48 5H-26L-15 0H15L26 5H48" opacity=".65" />
          <circle r="23" strokeDasharray="1 5.57" strokeWidth="3" />
          <path d="M-17 0A17 17 0 1 0 17 0A17 17 0 1 0 -17 0M0 -26L17 0 0 26 -17 0Z" />
          <path d="M0 -14L7 0 0 14 -7 0Z" fill="currentColor" />
          <path d="M-83 0l5 -3 5 3 -5 3ZM83 0l-5 -3 -5 3 5 3Z" fill="currentColor" />
        </svg>
      </div>
      <div className="table-wrap silver-layout">
        <div className="silver-copy">
          <p className="table-kicker"><Eclipse size={18} aria-hidden="true" /> A mirror puzzle</p>
          <h2 className="table-title" id="mirror-title">Break the <em>seal.</em></h2>
          <p className="table-description">A Lightling is trapped in the diamond. Turn the mirror to free it with a beam of light. Build puzzles like this on your own map.</p>
          <Link className="table-text-button" to="/effects"
            onClick={() => posthog.capture(ANALYTICS_EVENTS.LandingCtaClicked, { placement: "workshop", action: "explore_effects" })}>
            Explore the effects library <ArrowUpRight size={18} />
          </Link>
        </div>
        <div className="silver-puzzle" data-lit={hit}>
          <svg className="silver-room" viewBox="0 0 610 315" fill="none" aria-hidden="true">
            <defs>
              <pattern id="stone-grid" width="38" height="38" patternUnits="userSpaceOnUse">
                <path d="M0 38V0H38" stroke="#faedc9" strokeOpacity=".11"/>
                <circle r="1.5" fill="#e8d9ad" opacity=".4" />
              </pattern>
              <linearGradient id="cut-glass" x2="0%" y2="100%">
                <stop stopColor="#fff" /><stop offset=".4" stopColor="#52e8df" /><stop offset="1" stopColor="#17788a" />
              </linearGradient>
              {["#ffd77a", "#30f5d9"].map((color, i) => (
                <radialGradient key={color} id={"corner-" + i}>
                  <stop stopColor={color} stopOpacity=".86" />
                  <stop offset=".5" stopColor={color} stopOpacity=".21" />
                  <stop offset="1" stopColor={color} stopOpacity="0" />
                </radialGradient>
              ))}
              <radialGradient id="room-fade">
                <stop offset=".72" stopColor="#fff" /><stop offset="1" />
              </radialGradient>
              <mask id="room-edge" maskUnits="userSpaceOnUse" x="0" y="-65" width="660" height="400">
                <ellipse cx="320" cy="170" rx="344" ry="208" fill="url(#room-fade)" />
              </mask>
            </defs>
            <rect width="630" height="350" fill="url(#stone-grid)" mask="url(#room-edge)" />
            <g mask={hit ? undefined : "url(#room-edge)"}>
              <path d={path} stroke="#ffa42b" strokeWidth="13" className="silver-bloom" />
              <path d={path} stroke="#ffc44d" strokeWidth="5" />
              <path d={path} stroke="#fff8dd" strokeWidth="2.5" />
            </g>
            <g transform={`translate(${seal.x} ${seal.y})`} className="seal-target" stroke="currentColor">
              <circle r="126" stroke="none" fill="url(#corner-1)" />
              <circle r="55" strokeWidth="3" strokeDasharray="2 6.64" />
              <circle r="49" />
              <path d="M0 -41L32 0 0 41 -32 0Z M0 -31L21 0 0 31 -21 0Z" strokeWidth="2" fill="#142625" />
              <g className="seal-crystal">
                <path d="M0 -23 14 0 0 23 -14 0Z" fill="currentColor" />
                <path d="M0 -22V22L14 0Z" fill="#239a8e" stroke="none" />
              </g>
              {hit && <image href="/lightling.svg" width="37" height="37" x="-19" y="-18" />}
            </g>
            <circle cx={source.x} cy={source.y} r="138" fill="url(#corner-0)" />
            <circle cx={pivot.x} cy={pivot.y} r="84" fill="url(#corner-0)" />
            <circle cx={pivot.x} cy={pivot.y} r="77" stroke="#dcc7a2" strokeDasharray="1 6.46" strokeWidth="6" opacity=".67" />
            <g transform={`translate(${source.x} ${source.y})`}>
              <circle r="26" fill="#1b1210" stroke="#ffc27b" strokeWidth="2" />
              <image href="/lightling.svg" width="38" height="38" x="-20" y="-19" />
            </g>
            <g transform={`translate(${pivot.x} ${pivot.y}) rotate(${angle})`}>
              <path d="M-74 0L-65 -8H65L74 0 65 8H-65Z" fill="#112626" stroke="#d5fefb" strokeWidth="2" />
              <rect x="-63" y="-5" width="126" height="10" rx="2" fill="url(#cut-glass)" />
              <circle r="9" fill="#fff" stroke="#ffb448" strokeWidth="3" />
            </g>
            <circle cx={pivot.x} cy={pivot.y} r="77" fill="transparent" className="silver-grip"
              onPointerDown={event => {
                if (event.isPrimary && event.button === 0) event.currentTarget.setPointerCapture(event.pointerId);
              }}
              onPointerMove={turn} />
          </svg>
          <div className="silver-control">
            <label htmlFor="mirror-angle">Mirror angle</label>
            <LightSlider id="mirror-angle" min={-58} max={-2} value={angle} aria-valuetext={`${-angle} degrees`} onChange={rotate} />
            <button type="button" aria-label="Reset mirror" onClick={() => setAngle(initial)}><RotateCcw size={16} /></button>
          </div>
          <p role="status" className="silver-result">{hit ? "Seal broken. The Lightling is free!" : "Aim for the diamond"}</p>
        </div>
      </div>
    </section>
  );
}
