import { useEffect, useState } from "react";
import { Assets, Texture as PixiTexture } from "pixi.js";
import { TOKEN_SUFFIX } from "@/lib/imageLoader";
import type { TokenTemplate } from "@shared/index";

const MAX_RETRY_DELAY = 60_000;

export function useTokenTextures(templates: TokenTemplate[]) {
  const [texturesByUrl, setTexturesByUrl] = useState<Record<string, PixiTexture>>({});
  // The player window gets a new templates array with every message, so compare the URLs themselves.
  const urls = JSON.stringify([...new Set(templates.map((template) => template.imageUrl))]);

  useEffect(() => {
    let cancelled = false;
    const retries = new Map<string, ReturnType<typeof setTimeout>>();

    // Pixi shares one request between loads of the same URL, and keeps loaded images but not failed ones.
    const load = async (url: string, attempt = 0) => {
      retries.delete(url);
      try {
        const texture = await Assets.load<PixiTexture>({ src: url + TOKEN_SUFFIX, parser: "loadTextures" });
        if (!cancelled) {
          setTexturesByUrl((prev) => (prev[url] === texture ? prev : { ...prev, [url]: texture }));
        }
      } catch (error) {
        if (cancelled) {
          return;
        }
        console.error("Failed to load token texture:", error);
        const delay = Math.min(1000 * 2 ** attempt, MAX_RETRY_DELAY);
        retries.set(url, setTimeout(() => void load(url, attempt + 1), delay));
      }
    };
    const retryNow = () => {
      for (const [url, timer] of retries) {
        clearTimeout(timer);
        void load(url);
      }
    };

    for (const url of JSON.parse(urls) as string[]) {
      void load(url);
    }
    window.addEventListener("online", retryNow);

    return () => {
      cancelled = true;
      window.removeEventListener("online", retryNow);
      retries.forEach((timer) => clearTimeout(timer));
    };
  }, [urls]);

  const textures: Record<string, PixiTexture> = {};
  for (const { id, imageUrl } of templates) {
    if (texturesByUrl[imageUrl]) {
      textures[id] = texturesByUrl[imageUrl];
    }
  }
  return textures;
}
