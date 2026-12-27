import { useEffect, useState } from "react";
import { Assets, Texture as PixiTexture } from "pixi.js";
import { OVERVIEW_SIDE } from "@shared/mapTiles";
import { mapLoader } from "@/components/templates/GameCanvas/mapLoader";
import type { MapTileSet } from "@/components/templates/GameCanvas/types";
import "@/lib/imageLoader";

/** The overview, with the size of the full map, so everything on it keeps its place. */
async function loadOverview({ width, height, baseUrl, keys }: MapTileSet) {
  const texture = await Assets.load<PixiTexture>({
    src: baseUrl + keys[0], parser: "loadTextures", data: { resolution: OVERVIEW_SIDE / Math.max(width, height) },
  });
  texture.orig.width = width;
  texture.orig.height = height;
  return texture;
}

/** With `tiles` this loads only their overview, and the whole map when that fails. `tiled` tells which one it is. */
export function useMapTexture(mapUrl: string, tiles: MapTileSet | null = null) {
  const [result, setResult] = useState<{ url: string; texture: PixiTexture | null; failed: boolean; tiled?: boolean } | null>(null);

  useEffect(() => {
    let isMounted = true;
    const isBlob = mapUrl.startsWith("blob:");
    const isUploadThing = mapUrl.includes(".ufs.sh/f/");
    const parser = isUploadThing ? mapLoader.id : isBlob ? "loadTextures" : undefined;

    const loadTexture = async () => {
      if (tiles) {
        try {
          const texture = await loadOverview(tiles);
          if (isMounted) setResult({ url: mapUrl, texture, failed: false, tiled: true });
          return;
        } catch (error) {
          console.error("Failed to load the map's overview:", error);
          if (!isMounted) return;
        }
      }
      try {
        const texture = await Assets.load({ src: mapUrl, parser });
        if (isMounted) {
          setResult({ url: mapUrl, texture, failed: false });
        }
      } catch (error) {
        if (isMounted) setResult({ url: mapUrl, texture: null, failed: true });
        console.error("Failed to load texture:", error);
      }
    };

    void loadTexture();

    return () => {
      isMounted = false;
    };
  }, [mapUrl, tiles]);

  const current = result?.url === mapUrl ? result : null;
  return { mapTexture: current?.texture ?? null, mapFailed: current?.failed ?? false, tiled: current?.tiled ?? false };
}
