import { useEffect, useRef } from "react";
import { Assets, type Application as PixiApplication, type Texture as PixiTexture } from "pixi.js";

import { TOKEN_SUFFIX } from "@/lib/imageLoader";
import { useTokenStore } from "@/stores/tokenStore/tokenStore";

/** Decoded images of closed scenes to keep: three scenes with 4096 px maps, or more with smaller ones. */
const MAX_CLOSED_BYTES = 256 * 1024 * 1024;

/** Image URLs per canvas whose images must stay: open ones, closing ones that can still draw, and `closed`. */
const canvases = new Set<Set<string>>();
/** Closed scenes whose images stay decoded, so going back to them is instant. The oldest is first. */
const closed: Set<string>[] = [];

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

/** Releases the oldest closed scenes over the limit. With no canvas open, the last one stays whatever its size. */
function releaseClosed() {
  const least = canvases.size > closed.length ? 0 : 1;
  const bytes = () => [...new Set(closed.flatMap((images) => [...images]))].reduce((sum, url) => {
    if (!Assets.cache.has(url)) return sum;
    const { pixelWidth, pixelHeight } = Assets.get<PixiTexture>(url).source;
    return sum + pixelWidth * pixelHeight * 4;
  }, 0);
  while (closed.length > least && bytes() > MAX_CLOSED_BYTES) release(closed.shift()!);
}

/**
 * Pixi keeps every loaded image decoded in memory until it is unloaded. This unloads the
 * map and token images of closed scenes, except recent ones and images another canvas uses.
 * Pass the returned function each Pixi app the canvas creates.
 */
export function useSceneImages(mapUrl: string, overviewUrl?: string) {
  const imagesRef = useRef(new Set<string>());

  useEffect(() => {
    const images = imagesRef.current;
    canvases.add(images);
    images.add(mapUrl);
    if (overviewUrl) images.add(overviewUrl);
    const addTokenImages = ({ tokenTemplates }: { tokenTemplates: { imageUrl: string }[] }) => {
      for (const { imageUrl } of tokenTemplates) images.add(imageUrl + TOKEN_SUFFIX);
    };
    // Also when these are still the previous scene's tokens: the token layer can already be drawing them.
    addTokenImages(useTokenStore.getState());
    releaseClosed();
    return useTokenStore.subscribe(addTokenImages);
  }, [mapUrl, overviewUrl]);

  return (app: PixiApplication) => {
    const close = () => setTimeout(() => {
      // Only a destroyed app has no stage. Any other app can still draw, so keep its images.
      if (app.stage) return;
      closed.push(imagesRef.current);
      releaseClosed();
    });
    // The stage is already gone when the canvas closed before Pixi finished starting.
    if (app.stage) app.stage.once("destroyed", close);
    else close();
  };
}
