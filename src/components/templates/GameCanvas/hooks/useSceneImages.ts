import { useEffect, useRef } from "react";
import { Assets, type Application as PixiApplication, type Texture as PixiTexture } from "pixi.js";

import { useLightStore } from "@/stores/lightStore/lightStore";
import { useTokenStore } from "@/stores/tokenStore/tokenStore";

/** Image URLs per canvas. A closed canvas stays listed until its Pixi app is destroyed, because it can still draw. */
const canvases = new Set<Set<string>>();

async function unloadUnused(url: string) {
  // Unloading during a load would give a destroyed texture to a scene that asks for the same image meanwhile.
  await Assets.loader.promiseCache[url]?.promise.catch(() => undefined);
  // Start in a new task, so no scene can mount between the check and the unload.
  await new Promise((resolve) => setTimeout(resolve));
  if ([...canvases].some((images) => images.has(url)) || !Assets.cache.has(url)) return;
  const image = Assets.get<PixiTexture>(url).source.resource;
  await Assets.unload(url);
  // Pixi's destroyed texture still references the decoded image, so free its pixels now.
  image.close?.();
}

/**
 * Pixi keeps every loaded image decoded in memory until it is unloaded. This unloads
 * the map and token images of a scene after it closes, unless another canvas uses them.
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
    return useTokenStore.subscribe(addTokenImages);
  }, [mapUrl, sceneId]);

  return (app: PixiApplication) => {
    const release = () => {
      const images = imagesRef.current;
      canvases.delete(images);
      for (const url of images) void unloadUnused(url);
    };
    // The stage is null when the canvas closed before Pixi finished starting.
    if (app.stage) app.stage.once("destroyed", release);
    else release();
  };
}
