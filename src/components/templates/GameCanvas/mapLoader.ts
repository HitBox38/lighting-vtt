import { ExtensionType, extensions, type LoaderParser, type Texture } from "pixi.js";
import { imageLoader } from "@/lib/imageLoader";
import { takeUploadedMap } from "@/utils/uploadedMap";

/**
 * The app's image loader, except that a map this tab has just uploaded is read from memory.
 * As a loader of its own, the texture stays cached and unloadable under the map's real URL.
 */
export const mapLoader = {
  id: "uploaded-map",
  extension: { type: ExtensionType.LoadParser, name: "uploaded-map" },
  // Only for loads that ask for it by id.
  test: () => false,
  async load(url, asset, loader) {
    const file = takeUploadedMap(url);
    if (file) {
      const local = URL.createObjectURL(file);
      try {
        return await imageLoader.load!<Texture>(local, asset, loader);
      } catch {
        // Download it instead, which also reports the error of a broken image.
      } finally {
        URL.revokeObjectURL(local);
      }
    }
    return imageLoader.load!<Texture>(url, asset, loader);
  },
  unload: (texture, asset, loader) => imageLoader.unload!(texture, asset, loader),
} satisfies LoaderParser<Texture>;

extensions.add(mapLoader);
