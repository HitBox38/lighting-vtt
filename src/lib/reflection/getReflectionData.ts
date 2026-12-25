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

/**
 * Traced lights, per mirrors array. The light store replaces a light or the mirrors
 * array whenever one changes and never edits them in place, so identity is enough:
 * dragging one light traces that light only. Entries die with their mirrors array.
 */
const traced = new WeakMap<Mirror[], WeakMap<Light, LightReflectionData>>();

export const getReflectionData = (
  lights: Light[],
  mirrors: Mirror[],
): Map<string, LightReflectionData> => {
  let cache = traced.get(mirrors);
  if (!cache) {
    cache = new WeakMap();
    traced.set(mirrors, cache);
  }
  const visibleMirrors = mirrors.filter((m) => !m.hidden);
  const result = new Map<string, LightReflectionData>();

  for (const light of lights) {
    let data = cache.get(light);
    if (!data) {
      data = traceLight(light, visibleMirrors);
      cache.set(light, data);
    }
    result.set(light.id, data);
  }

  return result;
};
