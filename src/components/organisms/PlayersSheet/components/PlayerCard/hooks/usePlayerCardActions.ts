import { useState } from "react";
import { useMutation } from "convex/react";
import { usePostHog } from "@posthog/react";
import { toast } from "sonner";
import type { ScenePlayer } from "@shared/index";
import { ConvexError } from "convex/values";

import { api } from "../../../../../../../convex/_generated/api";
import type { Id } from "../../../../../../../convex/_generated/dataModel";
import { usePendingAction } from "@/components/organisms/PlayersSheet/hooks/usePendingAction";
import { ANALYTICS_EVENTS } from "@/lib/analytics";
import { describeMutationError } from "@/lib/effects/errors";

const showUpdateError = (error: unknown) => {
  toast.error(error instanceof ConvexError
    ? describeMutationError(error)
    : "Player not updated. Check your connection and try again.");
};

export function usePlayerCardActions({
  player,
  sceneId,
  creatorId,
  isActive,
}: {
  player: ScenePlayer;
  sceneId: Id<"scenes">;
  creatorId: string;
  isActive: boolean;
}) {
  const posthog = usePostHog();
  const updatePlayer = useMutation(api.players.updatePlayer);
  const removePlayer = useMutation(api.players.removePlayer);
  const setPlayerActive = useMutation(api.players.setPlayerActive);
  const removal = usePendingAction();
  const [isRemoveOpen, setIsRemoveOpen] = useState(false);
  const [isEditing, setIsEditing] = useState(false);
  const [editPlayerName, setEditPlayerName] = useState(player.playerName);
  const [editCharacterName, setEditCharacterName] = useState(player.characterName);

  return {
    isEditing,
    editPlayerName,
    editCharacterName,
    setEditPlayerName,
    setEditCharacterName,
    startEditing: () => setIsEditing(true),
    cancelEditing: () => {
      setEditPlayerName(player.playerName);
      setEditCharacterName(player.characterName);
      setIsEditing(false);
    },
    saveProfile: () => {
      if (!editPlayerName.trim() || !editCharacterName.trim()) {
        return;
      }
      void updatePlayer({
        sceneId,
        creatorId,
        playerId: player.id,
        playerName: editPlayerName.trim(),
        characterName: editCharacterName.trim(),
      }).catch(showUpdateError);
      posthog.capture(ANALYTICS_EVENTS.PlayersPlayerUpdated);
      setIsEditing(false);
    },
    toggleActive: () => {
      void setPlayerActive({
        sceneId,
        creatorId,
        playerId: player.id,
        active: !isActive,
      }).catch(showUpdateError);
      posthog.capture(ANALYTICS_EVENTS.PlayersPlayerActiveToggled, { active: !isActive });
    },
    isRemoveOpen,
    setIsRemoveOpen,
    isRemoving: removal.isPending,
    remove: async (resetInvite: boolean) => {
      posthog.capture(ANALYTICS_EVENTS.PlayersPlayerRemoved, { mode: resetInvite ? "reset_link" : "keep_link" });
      const removed = await removal.run(
        () => removePlayer({ sceneId, creatorId, playerId: player.id, resetInvite }),
        "Could not remove the player. Try again.",
      );
      if (!removed) return;
      setIsRemoveOpen(false);
      toast.success(resetInvite ? "Player removed and invite link reset." : "Player removed.");
    },
    assignToken: (tokenInstanceId: string) => {
      void updatePlayer({
        sceneId,
        creatorId,
        playerId: player.id,
        tokenInstanceIds: [...player.tokenInstanceIds, tokenInstanceId],
      }).catch(showUpdateError);
      posthog.capture(ANALYTICS_EVENTS.PlayersTokenAssigned);
    },
    unassignToken: (tokenInstanceId: string) => {
      void updatePlayer({
        sceneId,
        creatorId,
        playerId: player.id,
        tokenInstanceIds: player.tokenInstanceIds.filter((id) => id !== tokenInstanceId),
      }).catch(showUpdateError);
      posthog.capture(ANALYTICS_EVENTS.PlayersTokenUnassigned);
    },
  };
}
