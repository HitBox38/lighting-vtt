/** A small picture of the map and the size the full map will have. */
export interface MapPreview {
  url: string;
  width: number;
  height: number;
}

/** Where the files of a map cut into tiles are; `keys` are in the order of `mapTileGrid`. */
export interface MapTileSet {
  width: number;
  height: number;
  baseUrl: string;
  keys: string[];
}

export interface GameCanvasProps {
  mapUrl: string;
  isGM?: boolean;
  remotePlayerId?: string | null;
  sceneId?: string | null;
  needsThumbnail?: boolean;
  thumbnailUrl?: string;
  /** "missing" lets this page make the tiles of a large map. */
  mapTiles?: MapTileSet | "missing" | null;
}
