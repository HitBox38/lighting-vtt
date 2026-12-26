import { useEffect, useEffectEvent, useRef, useState } from "react";
import { ArrowDown, Pause, Play, RotateCcw } from "lucide-react";
import { usePostHog } from "@posthog/react";
import { ANALYTICS_EVENTS } from "@/lib/analytics";
import { restWhenIdle } from "./restWhenIdle";
import { gate, illuminate, start, type Point } from "./ruins";

const signs = [
  "M-3 5V-5L3 0L-3 3", "M-3 -4L0 5L3 -4M-3 0H3", "M0 5V-5M-3 -2L0 1L3 -2",
  "M-3 4L3 -4M-3 -4L3 4", "M-3 5L3 1L-3 -1L3 -5", "M-3 -2L0 -5L3 -2L0 1L-3 -2M0 1V5",
];

function Portal() {
  return (
    <svg aria-hidden="true" viewBox="-100 -100 200 200" className="table-gate" fill="none" stroke="currentColor">
      <circle r="76" strokeDasharray="1 5.63" strokeWidth="3" />
      <circle r="70" />
      <g className="gate-runes">
        {Array.from({ length: 24 }, (_, i) => (
          <path key={i} transform={`rotate(${i * 15}) translate(0 -61)`} d={signs[i % signs.length]} strokeWidth="1.6" />
        ))}
      </g>
      <circle r="52" strokeWidth="2" />
      <circle r="48" strokeDasharray="31 4 10 5.27" strokeWidth="1.5" />
      <g className="gate-vortex">
        <path d="M-43 6C-46 -28 -13 -50 16 -40S48 -2 34 17C26 29 5 31 -1 20" strokeWidth="2.5" />
        <path d="M41 -8C44 30 10 54 -22 36S-36 -17 -12 -22C7 -27 20 -11 13 1" strokeWidth="2" />
        <path d="M-10 12C-27 -4 -8 -33 16 -18S27 29 -7 33" />
      </g>
      <path fill="currentColor" d="M0 -12Q1 -2 8 0Q1 2 0 12Q-1 2 -8 0Q-1 -2 0 -12" />
      {[0, 90, 180, 270].map(angle => (
        <path key={angle} transform={`rotate(${angle})`} d="M0 -88L4 -76L0 -66L-4 -76Z" fill="currentColor" />
      ))}
    </svg>
  );
}

const clamp = (n: number, min: number, max: number) => Math.min(max, Math.max(min, n));

export function Encounter({ onPortalChange }: { onPortalChange(open: boolean): void }) {
  const posthog = usePostHog();
  const scene = useRef<HTMLDivElement>(null);
  const token = useRef<HTMLButtonElement>(null);
  const reset = useRef<HTMLButtonElement>(null);
  const map = useRef<HTMLCanvasElement>(null);
  const torch = useRef<HTMLCanvasElement>(null);
  const drawing = useRef<HTMLImageElement>(null);
  const [status, setStatus] = useState<"start" | "moved" | "open">("start");
  const [paused, setPaused] = useState(false);
  const updatePortal = useEffectEvent((open: boolean) => {
    onPortalChange(open);
    if (open) posthog.capture(ANALYTICS_EVENTS.LandingShowcaseChanged, { view: "portal" });
  });

  useEffect(() => {
    const area = scene.current!;
    const handle = token.current!;
    const image = drawing.current!;
    const ground = map.current!.getContext("2d");
    const patch = torch.current!.getContext("2d");
    if (!ground || !patch) return;

    const controller = new AbortController();
    const { signal } = controller;
    const motion = matchMedia("(prefers-reduced-motion: reduce)");
    let lights: ReturnType<typeof illuminate> | undefined;
    let view = new DOMMatrix();
    let position = start;
    let open = false;
    let stacked = false;
    let width = 0, height = 0, minX = 0;
    let frame = 0;

    function render(point: Point) {
      if (width <= 0 || height <= 0) return;
      const x = clamp(point.x, minX, width - 40);
      // Keep the draggable token above the pause, reset and next-step controls.
      const y = clamp(point.y, stacked ? 36 : 118, Math.max(height * .615, height - 110));
      handle.style.transform = `translate(${x}px, ${y}px)`;
      position = view.inverse().transformPoint({ x, y });
      if (!open && Math.hypot(position.x - gate.x, position.y - gate.y) < 76) {
        open = true;
        lights?.paintMap(true);
        setStatus("open");
        updatePortal(true);
      }
      patch!.canvas.style.transform = `translate(${position.x - 350}px, ${position.y - 350}px)`;
      lights?.paintTorch(position, open);
    }

    function resize() {
      width = area.clientWidth;
      height = area.clientHeight;
      // Keep the last invertible transform and world position while hidden.
      if (width <= 0 || height <= 0) return;
      stacked = area.offsetTop > 0;
      const scale = stacked
        ? Math.min(width / 795, height / 554)
        : Math.min(width / 1910, height / 1025);
      minX = stacked ? 36 : width * 0.535;
      const cx = width * (stacked ? 0.229 : 0.603);
      const cy = height * (stacked ? 0.614 : 0.612);
      view = new DOMMatrix().translate(cx, cy).rotate(stacked ? -31 : -29)
        .scale(scale).translate(-start.x, -start.y);
      area.style.setProperty("--map-transform", view.toString());
      render(view.transformPoint(position));
    }

    function ready() {
      if (signal.aborted || !image.naturalWidth) return;
      lights = illuminate(image, ground!, patch!);
      lights.paintMap(open);
      lights.paintTorch(position, open);
      area.dataset.ready = "";
      stayAwake();
    }

    const observer = new ResizeObserver(resize);
    observer.observe(area);
    let onScreen = true;
    let resting = false;
    const updatePaused = () => area.toggleAttribute("data-paused", !onScreen || resting);
    const stayAwake = restWhenIdle(rest => {
      resting = rest;
      updatePaused();
    }, signal);
    const visibility = new IntersectionObserver(([entry]) => {
      onScreen = entry.isIntersecting;
      updatePaused();
    });
    visibility.observe(area);
    resize();
    void image.decode().then(ready, () => {
      if (!signal.aborted) area.dataset.failed = "";
    });

    function moveTo(destination: Point) {
      cancelAnimationFrame(frame);
      if (!open) setStatus("moved");
      const from = view.transformPoint(position);
      const then = performance.now();
      function move(now: number) {
        const t = motion.matches || area.hasAttribute("data-still") ? 1 : clamp((now - then) / 480, 0, 1);
        const progress = t * t * (3 - 2 * t);
        render({
          x: from.x + (destination.x - from.x) * progress,
          y: from.y + (destination.y - from.y) * progress,
        });
        if (t < 1) frame = requestAnimationFrame(move);
      }
      frame = requestAnimationFrame(move);
    }

    function restart() {
      cancelAnimationFrame(frame);
      if (open) lights?.paintMap(false);
      open = false;
      updatePortal(false);
      setStatus("start");
      render(view.transformPoint(start));
      handle.focus({ preventScroll: true });
    }

    reset.current!.addEventListener("click", restart, { signal });
    let drag: { id: number; x: number; y: number; source: Point } | undefined;
    let moved = false;
    handle.addEventListener("pointerdown", e => {
      if (!e.isPrimary || e.button !== 0) return;
      cancelAnimationFrame(frame);
      moved = false;
      drag = { id: e.pointerId, x: e.clientX, y: e.clientY, source: view.transformPoint(position) };
      handle.setPointerCapture(e.pointerId);
    }, { signal });
    handle.addEventListener("pointermove", e => {
      if (!drag || e.pointerId !== drag.id) return;
      const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
      if (!moved && Math.hypot(dx, dy) < 4) return;
      if (!moved && !open) setStatus("moved");
      moved = true;
      const target = { x: drag.source.x + dx, y: drag.source.y + dy };
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => render(target));
    }, { signal });
    handle.addEventListener("lostpointercapture", () => { drag = undefined; }, { signal });
    handle.addEventListener("click", e => {
      if (e.detail && moved) return;
      if (open) restart();
      else moveTo(view.transformPoint(gate));
    }, { signal });
    area.addEventListener("click", e => {
      if (e.target instanceof Element && e.target.closest(".table-gate")) {
        moveTo(view.transformPoint(gate));
        return;
      }
      if (e.target !== area) return;
      const rect = area.getBoundingClientRect();
      if (e.clientX - rect.left >= minX) {
        moveTo({ x: e.clientX - rect.left, y: e.clientY - rect.top });
      }
    }, { signal });
    handle.addEventListener("keydown", e => {
      const steps: Record<string, number[]> = {
        ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1],
      };
      if (e.key === "Home" || e.key === "Escape") {
        e.preventDefault();
        restart();
      } else if (steps[e.key]) {
        e.preventDefault();
        cancelAnimationFrame(frame);
        if (!open) setStatus("moved");
        const [dx, dy] = steps[e.key];
        const { x, y } = view.transformPoint(position);
        render({ x: x + dx * 22, y: y + dy * 22 });
      }
    }, { signal });
    return () => {
      controller.abort();
      observer.disconnect();
      visibility.disconnect();
      cancelAnimationFrame(frame);
    };
  }, []);

  return (
    <div className="table-scene" data-status={status} ref={scene} data-still={paused ? "" : undefined}>
      <div className="table-art" aria-hidden="true">
        <div className="table-world">
          <img ref={drawing} src="/landing/temple-ink-2400.webp" alt="" width={2400} height={1788} fetchPriority="high" />
          <canvas ref={map} width={2400} height={1788} />
          <canvas ref={torch} width={700} height={700} />
          <Portal />
        </div>
      </div>
      <p id="torch-help" className="sr-only">
        Drag the Lightling to illuminate the map or use the arrow keys.
        Press Enter to cross the bridge to the portal. Escape resets the scene.
      </p>
      <button
        type="button"
        className="table-torch"
        ref={token}
        aria-label={status === "open" ? "Reset the Lightling's torch" : "Drag to the portal or activate to move the Lightling"}
        aria-describedby="torch-help"
      >
        <span className="torch-coin">
          <img src="/lightling.svg" alt="" width={42} height={42} draggable={false} />
        </span>
        <span className="torch-sparks" aria-hidden="true">
          {Array.from({ length: 9 }, (_, i) => <i key={i} />)}
        </span>
        {status === "start" && (
          <span className="torch-note" aria-hidden="true">
            <svg viewBox="0 0 64 44" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
              <path d="M61 39Q15 44 6 5M2 18L5 4L18 12" />
            </svg>
            Drag to the portal
          </span>
        )}
      </button>
      {status === "open" && (
        <a href="#how-it-works" className="portal-next">
          See what players see <ArrowDown size={16} aria-hidden="true" />
        </a>
      )}
      <button ref={reset} hidden={status === "start"} type="button" className="table-reset">
        <RotateCcw size={15} aria-hidden="true" />
        Reset scene
      </button>
      <button type="button" className="table-motion" onClick={() => setPaused(!paused)}
        aria-label={paused ? "Play map animations" : "Pause map animations"}>
        {paused ? <Play size={15} /> : <Pause size={15} />}
      </button>
      <span role="status" className="sr-only">{status === "open" && "Portal opened. The bridge is lit with blue fire."}</span>
    </div>
  );
}
