import { useAuth } from "@clerk/react";
import { useMutation } from "convex/react";
import type { Texture } from "pixi.js";
import { useEffect, useEffectEvent } from "react";
import { mapTileGrid } from "@shared/mapTiles";

import { api } from "../../../../../convex/_generated/api";
import type { Id } from "../../../../../convex/_generated/dataModel";
import { afterPageLoad } from "@/lib/afterPageLoad";
import { canCutMapTiles, cutMapTiles } from "@/utils/cutMapTiles";
import { uploadMapTiles } from "@/utils/uploadthing";

// One try per scene and tab, so reopening a scene cannot run it twice or repeat a failure.
const attempted = new Set<string>();

/**
 * Cuts a large map into tiles in the background, from the picture already on screen, for every later visit.
 * Pass null unless the creator is viewing a scene without tiles. Failures stay silent: the original map keeps working.
 */
export function useMapTileBackfill(sceneId: string | null, mapTexture: Texture | null) {
  const { getToken } = useAuth();
  const finish = useMutation(api.mapTiles.finish);
  const discard = useMutation(api.mapTiles.discard);

  const backfill = useEffectEvent(async (id: Id<"scenes">, map: Texture) => {
    const image: unknown = map.source.resource;
    // A device whose graphics cannot hold the map has only a smaller copy.
    if (!(image instanceof ImageBitmap) || image.width !== map.width || image.height !== map.height) return;
    if (!mapTileGrid(image.width, image.height) || !canCutMapTiles() || attempted.has(id)) return;
    attempted.add(id);
    const size = { width: image.width, height: image.height };
    let begun = false;
    try {
      // Throws when the scene is closed meanwhile and its map released.
      const files = await cutMapTiles(image);
      if (!files) return;
      await uploadMapTiles(id, size, files, getToken, () => { begun = true; });
      await finish({ sceneId: id });
    } catch (error) {
      console.warn("Could not make map tiles:", error);
      // Never another tab's: that one makes the server refuse this one before it begins.
      if (begun) await discard({ sceneId: id }).catch(() => {});
    }
  });

  useEffect(() => {
    if (!sceneId || !mapTexture) return;
    return afterPageLoad(() => void backfill(sceneId as Id<"scenes">, mapTexture));
  }, [sceneId, mapTexture]);
}
