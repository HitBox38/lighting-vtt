import { traceRay } from "@/lib/reflection/rayTrace";
import type { Mirror } from "@shared/index";

export const source = { x: 76, y: 229 };
export const pivot = { x: 304, y: 229 };
export const seal = { x: 526, y: 74 };

export function mirrorAngle(dx: number, dy: number) {
  const degrees = Math.atan2(dy, dx) * 180 / Math.PI;
  // The two ends are interchangeable. Center the half-turn on the slider's midpoint.
  const folded = (degrees + 300) % 180 - 120;
  return Math.max(-58, Math.min(-2, Math.round(folded)));
}

// The illustration uses a single horizontal ray and the scene's reflection code.
export function reflectAt(degrees: number) {
  const radians = degrees * Math.PI / 180;
  const dx = 64 * Math.cos(radians), dy = 64 * Math.sin(radians);
  const mirror: Mirror = {
    id: "silver", locked: false, hidden: false, fixedWidth: true,
    x1: pivot.x - dx, y1: pivot.y - dy, x2: pivot.x + dx, y2: pivot.y + dy,
  };
  const [, bounce] = traceRay({ origin: source, direction: { x: 1, y: 0 } }, [mirror], 770);
  const vx = bounce.end.x - pivot.x, vy = bounce.end.y - pivot.y;
  const dot = ((seal.x - pivot.x) * vx + (seal.y - pivot.y) * vy) / (vx * vx + vy * vy);
  const t = Math.max(0, Math.min(dot, 1));
  const hit = Math.hypot(pivot.x + t * vx - seal.x, pivot.y + t * vy - seal.y) <= 31;
  return { hit, end: hit ? seal : bounce.end };
}
