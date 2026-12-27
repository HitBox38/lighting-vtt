import { ImageSource, Texture as PixiTexture } from "pixi.js";
import { useEffect, useState } from "react";

import type { MapPreview } from "@/components/templates/GameCanvas/types";

/** Stretches the scene's thumbnail over the place of the full map. Shows nothing when it cannot load. */
export function MapPreviewSprite({ url, width, height }: MapPreview) {
  const [texture, setTexture] = useState<PixiTexture | null>(null);

  useEffect(() => {
    let loaded: PixiTexture | undefined;
    const image = new Image();
    image.crossOrigin = "anonymous";
    image.onload = () => {
      loaded = new PixiTexture({ source: new ImageSource({ resource: image }) });
      setTexture(loaded);
    };
    image.src = url;
    // Runs after the sprite has left the stage, so Pixi never draws a destroyed texture.
    return () => {
      image.onload = null;
      image.src = "";
      loaded?.destroy(true);
    };
  }, [url]);

  return texture ? <pixiSprite texture={texture} width={width} height={height} /> : null;
}
