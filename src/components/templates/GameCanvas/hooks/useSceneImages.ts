import { useEffect, useRef } from "react";
import { Assets, type Application as PixiApplication, type Texture as PixiTexture } from "pixi.js";

import { useLightStore } from "@/stores/lightStore/lightStore";
import { useTokenStore } from "@/stores/tokenStore/tokenStore";

/** Image URLs per canvas whose images must stay: open ones, closing ones that can still draw, and `lastClosed`. */
const canvases = new Set<Set<string>>();
/** The scene closed last stays decoded until another canvas opens, so going straight back is instant. */
let lastClosed: Set<string> | null = null;

async function unloadUnused(url: string) {
  try {
    // An image still loading is not in the cache yet, so wait for it. If this ever fails, the image is only kept.
    await Assets.loader.promiseCache[url]?.promise;
  } catch {
    // A failed load leaves nothing to unload.
  }
  // Start in a new task, so no scene can mount between the check and the unload.
  await new Promise((resolve) => setTimeout(resolve));
  // A revoked blob: URL could not be loaded again.
  if (url.startsWith("blob:") || [...canvases].some((images) => images.has(url)) || !Assets.cache.has(url)) return;
  const texture = Assets.get<PixiTexture>(url);
  const image = texture.source.resource;
  await Assets.unload(url);
  // Pixi's destroyed texture still references the decoded image, so free its pixels now.
  if (texture.destroyed) image.close?.();
}

function release(images: Set<string>) {
  canvases.delete(images);
  for (const url of images) void unloadUnused(url);
}

/**
 * Pixi keeps every loaded image decoded in memory until it is unloaded. This unloads the
 * map and token images of closed scenes, except the last one and images another canvas uses.
 * Pass the returned function each Pixi app the canvas creates.
 */
export function useSceneImages(mapUrl: string, sceneId?: string | null) {
  const imagesRef = useRef(new Set<string>());

  useEffect(() => {
    const images = imagesRef.current;
    canvases.add(images);
    images.add(mapUrl);
    const addTokenImages = ({ tokenTemplates }: { tokenTemplates: { imageUrl: string }[] }) => {
      for (const template of tokenTemplates) images.add(template.imageUrl);
    };
    // On mount the token store can still hold the previous scene.
    if (useLightStore.getState().sceneId === sceneId) addTokenImages(useTokenStore.getState());
    if (lastClosed) release(lastClosed);
    lastClosed = null;
    return useTokenStore.subscribe(addTokenImages);
  }, [mapUrl, sceneId]);

  return (app: PixiApplication) => {
    const close = () => setTimeout(() => {
      // Only a destroyed app has no stage. Any other app can still draw, so keep its images.
      if (app.stage) return;
      const images = imagesRef.current;
      if (canvases.size > 1) release(images);
      else lastClosed = images;
    });
    // The stage is already gone when the canvas closed before Pixi finished starting.
    if (app.stage) app.stage.once("destroyed", close);
    else close();
  };
}
