import { useAuth } from "@clerk/react";
import { useMutation } from "convex/react";
import type { Texture } from "pixi.js";
import { useEffect, useEffectEvent } from "react";

import { api } from "../../../../../convex/_generated/api";
import type { Id } from "../../../../../convex/_generated/dataModel";
import { afterPageLoad } from "@/lib/afterPageLoad";
import { uploadThumbnail, useDeleteUploadedFile } from "@/utils/uploadthing";

// One try per scene and tab, so reopening a scene cannot run it twice or repeat a failure.
const attempted = new Set<string>();

/**
 * Gives a scene made before thumbnails existed its library picture, from the map already on screen.
 * Pass null unless the creator is viewing a scene without one. Failures stay silent: the card keeps showing the map.
 */
export function useThumbnailBackfill(sceneId: string | null, mapTexture: Texture | null) {
  const { getToken } = useAuth();
  const deleteFile = useDeleteUploadedFile();
  const setThumbnail = useMutation(api.scenes.setThumbnail);

  const backfill = useEffectEvent(async (id: string, map: Texture) => {
    if (attempted.has(id)) return;
    attempted.add(id);
    const file = await uploadThumbnail(map.source.resource, getToken);
    if (!file) return;
    const saved = await setThumbnail({ id: id as Id<"scenes">, thumbnailUrl: file.url }).catch(() => false);
    if (!saved) await deleteFile(file.key).catch(() => {});
  });

  useEffect(() => {
    if (!sceneId || !mapTexture) return;
    return afterPageLoad(() => { void backfill(sceneId, mapTexture); });
  }, [sceneId, mapTexture]);
}
