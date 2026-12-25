import type { Application as PixiApplication } from "pixi.js";

import {
  MAX_ZOOM,
  MIN_ZOOM,
} from "@/components/templates/GameCanvas/constants";
import type { MapPreview } from "@/components/templates/GameCanvas/types";

export const getCanvasFromApp = (app: PixiApplication | null) => {
  if (!app) {
    return null;
  }
  return (app.canvas ??
    (app.renderer as unknown as { view: HTMLCanvasElement })?.view ??
    null) as HTMLCanvasElement | null;
};

/** Null without the "#<width>x<height>" that uploadThumbnail adds: the thumbnail alone cannot tell the map's size. */
export const getMapPreview = (thumbnailUrl: string | undefined): MapPreview | null => {
  const size = thumbnailUrl?.match(/#([1-9]\d*)x([1-9]\d*)$/);
  return thumbnailUrl && size ? { url: thumbnailUrl, width: Number(size[1]), height: Number(size[2]) } : null;
};

export const clampScale = (value: number) =>
  Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, value));
