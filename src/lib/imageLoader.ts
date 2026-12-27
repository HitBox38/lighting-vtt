import { createTexture, extensions, getResolutionOfUrl, getTestContext, ImageSource, loadTextures, type Texture } from "pixi.js";
import { decodeImage, isFirefox } from "@/utils/decodeImage";
import { shrinkImage } from "@/utils/shrinkImage";

/** Pixi's image loader. In Firefox, the same steps with a decoder that does not freeze the page. */
const fullSizeLoader: typeof loadTextures = !isFirefox ? loadTextures : {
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

/** A longer map takes too much of a phone's memory: 256 MB at 8192 px, against 64 MB at this size. */
const PHONE_LIMIT = 4096;
/** A token is at most 192 map pixels wide, so more pixels than this only cost memory. */
const TOKEN_LIMIT = 1024;
/** Ends a token's URL. Pixi keeps images by URL, so a map with the same picture keeps its own full size. */
export const TOKEN_SUFFIX = "#token";

/** Also shrinks an image that is too large for this device's graphics, which would draw it black, for a phone, or for a token. */
export const imageLoader: typeof loadTextures = {
  ...fullSizeLoader,
  async load(url, asset, loader) {
    const texture = await fullSizeLoader.load!<Texture>(url, asset, loader);
    const { source } = texture;
    const longest = Math.max(source.pixelWidth, source.pixelHeight);
    const isToken = url.endsWith(TOKEN_SUFFIX);
    // WebGL 2 promises at least 2048.
    if (longest <= (isToken ? TOKEN_LIMIT : 2048)) return texture;
    // Pixi's own spare context: a new one could push the scene's context out.
    const gl = getTestContext();
    const maxSize = gl?.getParameter(gl.MAX_TEXTURE_SIZE);
    // Display scaling can make a laptop's screen this small too, but it has a mouse.
    const isPhone = Math.min(screen.width, screen.height) < 600 && matchMedia("(pointer: coarse)").matches;
    const limit = isToken ? TOKEN_LIMIT : Math.min(maxSize, isPhone ? PHONE_LIMIT : Infinity);
    // A lost context answers null.
    if (!limit || longest <= limit) return texture;

    const resource = await shrinkImage(source.resource, limit / longest).catch((error) => {
      if (!isToken && longest > maxSize) throw error;
    });
    // The picture is gone now, but this device can draw a token or a phone's map at its full size.
    if (!resource) return fullSizeLoader.load!<Texture>(url, asset, loader);
    const small = createTexture(new ImageSource({
      ...asset?.data,
      resource,
      alphaMode: source.alphaMode,
      resolution: resource.width / texture.width,
    }), loader!, url);
    // Exactly its old size in the scene: rounding to whole pixels would move everything by up to a pixel.
    small.orig.copyFrom(texture.orig);
    return small;
  },
};

// Takes the place of Pixi's own, so loads by name and by file extension both find it.
extensions.remove(loadTextures);
extensions.add(imageLoader);
