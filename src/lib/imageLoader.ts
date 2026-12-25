import { createTexture, extensions, getResolutionOfUrl, ImageSource, loadTextures } from "pixi.js";
import { decodeImage, isFirefox } from "@/utils/decodeImage";

/** Pixi's image loader. In Firefox, the same steps with a decoder that does not freeze the page. */
export const imageLoader: typeof loadTextures = !isFirefox ? loadTextures : {
  ...loadTextures,
  async load(url, asset, loader) {
    const response = await fetch(url);
    if (!response.ok) throw new Error(`Failed to fetch ${url}: ${response.status} ${response.statusText}`);
    const source = new ImageSource({
      resource: await decodeImage(await response.blob()),
      alphaMode: "premultiply-alpha-on-upload",
      resolution: asset?.data?.resolution || getResolutionOfUrl(url),
      ...asset?.data,
    });
    return createTexture(source, loader!, url);
  },
};

if (isFirefox) {
  // Takes the place of Pixi's own, so loads by name and by file extension both find it.
  extensions.remove(loadTextures);
  extensions.add(imageLoader);
}
