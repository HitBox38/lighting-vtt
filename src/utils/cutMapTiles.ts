import { mapTileGrid, OVERVIEW_SIDE, TILE_SIZE } from "@shared/mapTiles";
import { drawToBlob } from "@/utils/compressImage";
import { shrinkImage } from "@/utils/shrinkImage";

/** The app's own quality for maps, see `compressImage`. */
const QUALITY = 0.9;

/** Cutting holds the whole map in memory twice for a moment, so only a computer does it, never a phone or tablet. */
export const canCutMapTiles = () => matchMedia("(pointer: fine)").matches && Math.min(screen.width, screen.height) >= 600;

/** A tile lies on top of the overview, so a see-through map would show twice. */
function isOpaque(image: ImageBitmap): boolean {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 256;
  const context = canvas.getContext("2d", { willReadFrequently: true });
  if (!context) return false;
  context.drawImage(image, 0, 0, 256, 256);
  const { data } = context.getImageData(0, 0, 256, 256);
  for (let i = 3; i < data.length; i += 4) if (data[i] < 255) return false;
  return true;
}

/** The overview and tiles of `map`, in the order of `mapTileGrid`. Null when it gets none, or this browser cannot encode WebP. */
export async function cutMapTiles(map: ImageBitmap): Promise<File[] | null> {
  const { width, height } = map;
  const grid = mapTileGrid(width, height);
  if (!grid) return null;
  const files: File[] = [];
  /** One at a time, so only one tile is held uncompressed. */
  const add = async (image: ImageBitmap) => {
    const blob = await drawToBlob(image, image.width, image.height, "image/webp", QUALITY);
    if (blob) files.push(new File([blob], `${files.length}.webp`, { type: blob.type }));
    return blob !== null;
  };

  // `shrinkImage` takes its image away, and the scene is still showing this one.
  const overview = await shrinkImage(await createImageBitmap(map), OVERVIEW_SIDE / Math.max(width, height));
  try {
    if (!isOpaque(overview) || !await add(overview)) return null;
  } finally {
    overview.close();
  }
  for (const [index, level] of grid.levels.entries()) {
    const image = index === 0 ? map : await shrinkImage(await createImageBitmap(map), 1 / 2 ** index);
    try {
      for (let y = 0; y < level.height; y += TILE_SIZE) {
        for (let x = 0; x < level.width; x += TILE_SIZE) {
          const tile = await createImageBitmap(image, x, y, Math.min(TILE_SIZE, level.width - x), Math.min(TILE_SIZE, level.height - y));
          try {
            if (!await add(tile)) return null;
          } finally {
            tile.close();
          }
        }
      }
    } finally {
      if (image !== map) image.close();
    }
  }
  return files;
}
