/** Maps with a longer side than this are shown as an overview plus tiles. A 4096 px map takes 64 MB on the GPU. */
export const MIN_TILED_SIDE = 4096;
export const MAX_TILED_SIDE = 16384;
/** The files of an 8192 px square map. UploadThing stopped answering in the middle of a single upload of 1345 files. */
export const MAX_TILE_FILES = 321;
export const TILE_SIZE = 512;
/** The overview's longer side. Every WebGL 2 device can hold it. */
export const OVERVIEW_SIDE = 2048;
/** All files of one map together; far above a real map's, which come to about the size of the original. */
export const MAX_TILE_SET_BYTES = 64 * 1024 * 1024;

/** The whole map at one size, cut into tiles. Tile `column, row` is file `firstFile + row * columns + column`. */
export interface MapTileLevel {
  width: number;
  height: number;
  columns: number;
  rows: number;
  firstFile: number;
}

export interface MapTileGrid {
  /** The full map first, then each half the size of the one before, while clearly larger than the overview. */
  levels: MapTileLevel[];
  /** All tiles, plus the overview, which is file 0. */
  fileCount: number;
}

/** Null for a map that does not get tiles. */
export function mapTileGrid(width: number, height: number): MapTileGrid | null {
  const longest = Math.max(width, height);
  if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || Math.min(width, height) < 1) return null;
  if (longest <= MIN_TILED_SIDE || longest > MAX_TILED_SIDE) return null;
  const levels: MapTileLevel[] = [];
  let fileCount = 1;
  for (let scale = 1; scale === 1 || longest * scale > OVERVIEW_SIDE * 1.25; scale /= 2) {
    const level = { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
    const columns = Math.ceil(level.width / TILE_SIZE);
    const rows = Math.ceil(level.height / TILE_SIZE);
    levels.push({ ...level, columns, rows, firstFile: fileCount });
    fileCount += columns * rows;
  }
  return fileCount > MAX_TILE_FILES ? null : { levels, fileCount };
}
