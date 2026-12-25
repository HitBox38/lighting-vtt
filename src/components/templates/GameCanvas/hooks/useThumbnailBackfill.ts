import { useAuth } from "@clerk/react";
import type { Texture } from "pixi.js";
import { useEffect, useEffectEvent } from "react";

import type { Id } from "../../../../../convex/_generated/dataModel";
import { afterPageLoad } from "@/lib/afterPageLoad";
import { uploadThumbnail, useStoreThumbnail } from "@/utils/uploadthing";

// One try per scene and tab, so reopening a scene cannot run it twice or repeat a failure.
const attempted = new Set<string>();

/**
 * Gives a scene made before thumbnails existed its library picture, from the map already on screen.
 * Pass null unless the creator is viewing a scene without one. Failures stay silent: the card keeps showing the map.
 */
export function useThumbnailBackfill(sceneId: string | null, mapTexture: Texture | null) {
  const { getToken } = useAuth();
  const storeThumbnail = useStoreThumbnail();

  const backfill = useEffectEvent((id: string, map: Texture) => {
    if (attempted.has(id)) return;
    attempted.add(id);
    void storeThumbnail(id as Id<"scenes">, uploadThumbnail(map.source.resource, getToken, map));
  });

  useEffect(() => {
    if (!sceneId || !mapTexture) return;
    return afterPageLoad(() => backfill(sceneId, mapTexture));
  }, [sceneId, mapTexture]);
}
