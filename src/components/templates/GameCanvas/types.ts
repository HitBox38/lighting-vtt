export interface GameCanvasProps {
  mapUrl: string;
  isGM?: boolean;
  remotePlayerId?: string | null;
  sceneId?: string | null;
  needsThumbnail?: boolean;
}
