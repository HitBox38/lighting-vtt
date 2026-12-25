/** A small picture of the map and the size the full map will have. */
export interface MapPreview {
  url: string;
  width: number;
  height: number;
}

export interface GameCanvasProps {
  mapUrl: string;
  isGM?: boolean;
  remotePlayerId?: string | null;
  sceneId?: string | null;
  needsThumbnail?: boolean;
  thumbnailUrl?: string;
}
