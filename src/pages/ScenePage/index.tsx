import { useSceneQuery } from "@/lib/hooks/useSceneQuery";
import { readGuestPlayerToken } from "@/lib/playerSession";
import { RemotePlayerHud } from "@/components/organisms/RemotePlayerHud";
import { GameCanvas } from "@/components/templates/GameCanvas";
import { getRemotePlayerInfo } from "@/pages/ScenePage/helpers";
import { useAutosavePage } from "@/pages/ScenePage/hooks/useAutosavePage";
import { useDmOnline } from "@/pages/ScenePage/hooks/useDmOnline";
import { useLoadScene } from "@/pages/ScenePage/hooks/useLoadScene";
import { useMapTiles } from "@/pages/ScenePage/hooks/useMapTiles";
import { usePlayerTokenPositions } from "@/pages/ScenePage/hooks/usePlayerTokenPositions";
import { useSceneAnalytics } from "@/pages/ScenePage/hooks/useSceneAnalytics";
import { useSceneParams } from "@/pages/ScenePage/hooks/useSceneParams";
import { useSyncedSceneState } from "@/pages/ScenePage/hooks/useSyncedSceneState";
import { useLightStore } from "@/stores/lightStore/lightStore";

export function ScenePage() {
  const { isGM, sceneId, remotePlayerId, isRemotePlayer, effectiveIsGM } = useSceneParams();
  // The light store takes the presets when it loads a scene and keeps them, also when "Back to scenes" leads from here to the DM's page.
  const presetsLoaded = useLightStore((state) => state.sceneId === sceneId && state.creatorId !== null);
  const scene = useSceneQuery(sceneId, remotePlayerId, !isRemotePlayer && !presetsLoaded);
  const mapTiles = useMapTiles(sceneId, remotePlayerId);
  const isSceneCreator = scene?.isCreator === true;
  const { sceneLoaded, lastAppliedUpdatedAtRef } = useLoadScene(scene, sceneId);

  useSceneAnalytics({ sceneId, scene, isRemotePlayer, role: isRemotePlayer ? "remote_player" : effectiveIsGM && isSceneCreator ? "gm" : "player" });
  useAutosavePage(sceneId, isSceneCreator);
  useSyncedSceneState({
    scene,
    sceneLoaded,
    isNonGMView: !isGM || isRemotePlayer || !isSceneCreator,
    lastAppliedUpdatedAtRef,
  });
  usePlayerTokenPositions({ scene, sceneLoaded, isGM: isGM && isSceneCreator, isRemotePlayer });
  const dmOnline = useDmOnline(sceneId, remotePlayerId);

  if (scene === undefined || (scene && mapTiles === undefined)) {
    return (
      <div className="flex min-h-dvh flex-col items-center justify-center bg-background p-6 text-center text-foreground">
        <p>Loading scene...</p>
      </div>
    );
  }

  if (scene === null) {
    const disconnected = sceneId && remotePlayerId && readGuestPlayerToken(sceneId, remotePlayerId);
    return (
      <div role="status" className="flex min-h-dvh flex-col items-center justify-center gap-2 bg-background p-6 text-center text-foreground">
        <h1 className="text-lg font-semibold">{disconnected ? "Guest session disconnected" : "Scene unavailable"}</h1>
        <p className="max-w-md">{disconnected
          ? "If you moved your seat, continue in the other tab. Otherwise, ask the DM for a new invite."
          : "Sign in with a joined account, or use the invite link to join again."}</p>
      </div>
    );
  }

  return (
    <>
      <GameCanvas
        key={`${sceneId}:${effectiveIsGM && isSceneCreator}:${isRemotePlayer}`}
        mapUrl={scene.mapUrl}
        isGM={effectiveIsGM && isSceneCreator}
        needsThumbnail={effectiveIsGM && scene.isCreator && !scene.thumbnailUrl}
        thumbnailUrl={effectiveIsGM && scene.isCreator ? scene.thumbnailUrl : undefined}
        mapTiles={mapTiles}
        sceneId={sceneId}
        remotePlayerId={remotePlayerId}
      />
      {isRemotePlayer && sceneId && remotePlayerId ? (
        <RemotePlayerHud
          sceneId={sceneId}
          playerId={remotePlayerId}
          playerInfo={getRemotePlayerInfo(scene, remotePlayerId, isRemotePlayer)}
          dmOnline={dmOnline}
        />
      ) : null}
    </>
  );
}
