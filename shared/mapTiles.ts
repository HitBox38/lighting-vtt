/** Maps with a longer side than this are shown as an overview plus tiles. A 4096 px map takes 64 MB on the GPU. */
export const MIN_TILED_SIDE = 4096;
/** 1024 tiles, more than any map the 16 MB upload limit has room for in practice. */
export const MAX_TILED_SIDE = 16384;
export const TILE_SIZE = 512;
/** The overview's longer side. Every WebGL 2 device can hold it. */
export const OVERVIEW_SIDE = 2048;
/** All files of one map together; far above a real map's, which come to about the size of the original. */
export const MAX_TILE_SET_BYTES = 64 * 1024 * 1024;

export interface MapTileGrid {
  columns: number;
  rows: number;
  /** One per tile, plus the overview, which is file 0. Tile `column, row` is file `1 + row * columns + column`. */
  fileCount: number;
}

/** Null for a map that does not get tiles. */
export function mapTileGrid(width: number, height: number): MapTileGrid | null {
  const longest = Math.max(width, height);
  if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || Math.min(width, height) < 1) return null;
  if (longest <= MIN_TILED_SIDE || longest > MAX_TILED_SIDE) return null;
  const columns = Math.ceil(width / TILE_SIZE);
  const rows = Math.ceil(height / TILE_SIZE);
  return { columns, rows, fileCount: columns * rows + 1 };
}
