import { shallow } from "zustand/shallow";
import type { Light, Mirror } from "@shared/index";

import {
  generateConicRays,
  generateLineRays,
  generateRadialRays,
  getLightMaxDistance,
  traceRay,
} from "./rayTrace";
import type { LightReflectionData, Point, Ray, RaySegment } from "./types";

const emptyReflectionData = (): LightReflectionData => ({
  reflectionSegments: [],
  allSegments: [],
  hasReflections: false,
  primaryPolygon: [],
});

const raysForLight = (light: Light): Ray[] => {
  switch (light.type) {
    case "radial":
      return generateRadialRays(light, 128);
    case "conic":
      return generateConicRays(light, 64);
    case "line":
      return generateLineRays(light);
    default: {
      const _exhaustive: never = light;
      return _exhaustive;
    }
  }
};

const traceLight = (light: Light, visibleMirrors: Mirror[]): LightReflectionData => {
  if (light.hidden) {
    return emptyReflectionData();
  }

  const intensity = light.intensity ?? 1;
  const maxDist = getLightMaxDistance(light);
  const reflectionSegments: RaySegment[] = [];
  const allSegments: RaySegment[] = [];
  const primaryPolygon: Point[] = [];

  for (const ray of raysForLight(light)) {
    const segments = traceRay(ray, visibleMirrors, maxDist, intensity);
    allSegments.push(...segments);
    reflectionSegments.push(...segments.slice(1));

    const primaryEnd = segments[0]?.end;
    if (primaryEnd) {
      primaryPolygon.push(primaryEnd);
    }
  }

  return {
    reflectionSegments,
    allSegments,
    hasReflections: reflectionSegments.length > 0,
    primaryPolygon,
  };
};

/** A bounced ray never gets further from its light than the distance it may travel. */
const isInReach = (light: Light, mirror: Mirror): boolean => {
  const dx = mirror.x2 - mirror.x1;
  const dy = mirror.y2 - mirror.y1;
  const along = ((light.x - mirror.x1) * dx + (light.y - mirror.y1) * dy) / (dx * dx + dy * dy || 1);
  const t = Math.min(1, Math.max(0, along));
  const distance = Math.hypot(mirror.x1 + t * dx - light.x, mirror.y1 + t * dy - light.y);
  // One pixel of slack for the small step each bounce takes away from its mirror.
  return distance <= getLightMaxDistance(light) + 1;
};

/**
 * Traced lights, with the mirrors each was traced against. The light store replaces a light
 * or a mirror whenever one changes and never edits them in place, so identity is enough:
 * dragging a light traces that light only, dragging a mirror only the lights that reach it.
 */
const traced = new WeakMap<Light, { mirrors: Mirror[]; data: LightReflectionData }>();

export const getReflectionData = (
  lights: Light[],
  mirrors: Mirror[],
): Map<string, LightReflectionData> => {
  const visibleMirrors = mirrors.filter((m) => !m.hidden);
  const result = new Map<string, LightReflectionData>();

  for (const light of lights) {
    const reached = visibleMirrors.filter((mirror) => isInReach(light, mirror));
    let entry = traced.get(light);
    if (!entry || !shallow(entry.mirrors, reached)) {
      entry = { mirrors: reached, data: traceLight(light, reached) };
      traced.set(light, entry);
    }
    result.set(light.id, entry.data);
  }

  return result;
};
