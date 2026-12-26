import { ExtensionType, extensions, loadTextures, type LoaderParser, type Texture } from "pixi.js";
import { takeUploadedMap } from "@/utils/uploadedMap";

/**
 * Pixi's image loader, except that a map this tab has just uploaded is read from memory.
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
        return await loadTextures.load!<Texture>(local, asset, loader);
      } catch {
        // Download it instead, which also reports the error of a broken image.
      } finally {
        URL.revokeObjectURL(local);
      }
    }
    return loadTextures.load!<Texture>(url, asset, loader);
  },
  unload: (texture, asset, loader) => loadTextures.unload!(texture, asset, loader),
} satisfies LoaderParser<Texture>;

extensions.add(mapLoader);
