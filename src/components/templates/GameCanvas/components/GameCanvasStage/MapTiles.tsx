import { useApplication } from "@pixi/react";
import type { Container as PixiContainer } from "pixi.js";
import { useEffect, useRef } from "react";

import { createMapTileLayer } from "@/components/templates/GameCanvas/mapTileLayer";
import type { MapTileSet } from "@/components/templates/GameCanvas/types";

/** The full-size tiles in view, on top of the map's overview. */
export function MapTiles({ tiles }: { tiles: MapTileSet }) {
  const { app, isInitialised } = useApplication();
  const layerRef = useRef<PixiContainer>(null);

  useEffect(() => {
    const layer = layerRef.current;
    if (!isInitialised || !layer) return;
    return createMapTileLayer(app, layer, tiles);
  }, [app, isInitialised, tiles]);

  return <pixiContainer ref={layerRef} eventMode="none" />;
}
