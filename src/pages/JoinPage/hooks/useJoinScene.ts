import { analyticsOperationGuard } from "@/lib/analyticsOperation";
import { useAnalyticsReady } from "@/lib/hooks/useAnalyticsView";
import { useEffect, useRef, useState } from "react";
import { usePostHog } from "@posthog/react";
import { useUser } from "@clerk/react";
import { useConvexAuth, useMutation, useQuery } from "convex/react";
import { useNavigate, useParams } from "react-router-dom";
import { toast } from "sonner";

import { api } from "../../../../convex/_generated/api";
import { ANALYTICS_EVENTS, errorCategory, setSceneEntrySource } from "@/lib/analytics";
import {
  clearExpiredGuestSeat, createGuestPlayerToken, forgetGuestSeat, readGuestSeat, rememberGuestSeat, saveGuestPlayerToken,
} from "@/lib/playerSession";
import {
  getClerkDisplayName,
  getJoinErrorMessage,
} from "@/pages/JoinPage/helpers";

export function useJoinScene() {
  const { inviteCode } = useParams<{ inviteCode: string }>();
  const navigate = useNavigate();
  const posthog = usePostHog();
  const analyticsReady = useAnalyticsReady();
  const { user } = useUser();
  const { isLoading: authLoading, isAuthenticated } = useConvexAuth();
  const sceneInfo = useQuery(
    api.players.getSceneByInviteCode,
    inviteCode && !authLoading ? { inviteCode } : "skip",
  );
  const joinScene = useMutation(api.players.joinScene);
  const resumeGuestSeat = useMutation(api.players.resumeGuestSeat);
  const [forgottenScene, setForgottenScene] = useState<string>();
  const [playerNameDraft, setPlayerNameDraft] = useState("");
  const [characterName, setCharacterName] = useState("");
  const [isJoining, setIsJoining] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inviteStateTrackedRef = useRef<string | null>(null);
  const playerName = playerNameDraft || getClerkDisplayName(user);
  const seat = sceneInfo && !user && !isAuthenticated && sceneInfo._id !== forgottenScene
    ? readGuestSeat(sceneInfo._id) : undefined;
  const alreadyJoined = !!sceneInfo?.alreadyJoined || !!seat;
  const invitedSceneId = sceneInfo?._id;

  useEffect(() => {
    if (invitedSceneId) clearExpiredGuestSeat(invitedSceneId);
  }, [invitedSceneId]);

  function forgetSeat() {
    if (!sceneInfo) return;
    if (readGuestSeat(sceneInfo._id)?.rememberToken === seat?.rememberToken) forgetGuestSeat(sceneInfo._id);
    setForgottenScene(sceneInfo._id);
    setError(null);
  }

  useEffect(() => {
    inviteStateTrackedRef.current = null;
  }, [inviteCode]);

  useEffect(() => {
    if (!analyticsReady || sceneInfo === undefined) {
      return;
    }
    if (sceneInfo === null) {
      if (inviteStateTrackedRef.current !== "invalid") {
        posthog.capture(ANALYTICS_EVENTS.JoinInviteInvalid);
        inviteStateTrackedRef.current = "invalid";
      }
      return;
    }
    if (!sceneInfo.dmOnline) {
      if (inviteStateTrackedRef.current !== "dm_offline") {
        posthog.capture(ANALYTICS_EVENTS.JoinDmOffline);
        inviteStateTrackedRef.current = "dm_offline";
      }
      return;
    }
    if (inviteStateTrackedRef.current !== "valid") {
      posthog.capture(ANALYTICS_EVENTS.JoinInviteValid, { already_joined: alreadyJoined, scene_id: sceneInfo._id, auth_type: user ? "account" : "guest" });
      inviteStateTrackedRef.current = "valid";
    }
  }, [sceneInfo, alreadyJoined, posthog, analyticsReady, user]);

  const handleJoin = async (remember = false) => {
    // Rejoining needs no names: the server resumes the player it already has.
    if (!sceneInfo || !inviteCode || isJoining || authLoading || !!user !== isAuthenticated || (!alreadyJoined && (!playerName.trim() || !characterName.trim()))) {
      return;
    }
    const sceneId = sceneInfo._id;
    const currentSeat = user ? undefined : readGuestSeat(sceneId);
    if (seat && !currentSeat && Date.now() >= seat.expiresAt) {
      clearExpiredGuestSeat(sceneId);
      setForgottenScene(sceneId);
      setError("Your 12-hour rejoin window expired. Join again and ask the DM to reassign your tokens.");
      return;
    }
    // Another tab may have saved or forgotten a seat since this form opened.
    if (currentSeat?.rememberToken !== seat?.rememberToken) {
      setError("The saved seat changed. Reopen the invite to continue.");
      return;
    }
    const measurable = analyticsOperationGuard();
    const context = { scene_id: sceneInfo._id, role: "remote_player", auth_type: user ? "account" : "guest", attempt_id: crypto.randomUUID() };
    posthog.capture(ANALYTICS_EVENTS.JoinSceneStarted, context);
    setIsJoining(true);
    setError(null);
    const result = await submitJoin();
    setIsJoining(false);
    if (!result.ok) {
      setError(result.message);
    }

    async function submitJoin(): Promise<{ ok: true } | { ok: false; message: string }> {
      try {
        const guestToken = user ? undefined : createGuestPlayerToken();
        let playerId: string;
        if (seat && guestToken) {
          const resumed = await resumeGuestSeat({
            sceneId, inviteCode: inviteCode!, playerId: seat.playerId, rememberToken: seat.rememberToken, guestToken,
          });
          if (!resumed) {
            forgetSeat();
            return { ok: false, message: "That saved seat is no longer available. Join again below." };
          }
          playerId = seat.playerId;
        } else {
          const rememberToken = guestToken && remember ? createGuestPlayerToken() : undefined;
          playerId = await joinScene({
            sceneId, inviteCode, playerName: playerName.trim(), characterName: characterName.trim(),
            clerkUserId: user?.id, guestToken, rememberToken,
          });
          if (rememberToken && !rememberGuestSeat(sceneId, playerId, rememberToken)) {
            toast.warning("This browser couldn’t remember your seat. Keep this tab open.");
          }
        }
        if (guestToken) saveGuestPlayerToken(sceneId, playerId, guestToken);
        if (measurable()) posthog.capture(ANALYTICS_EVENTS.JoinSceneSucceeded, context);
        setSceneEntrySource("join");
        navigate(`/scene?id=${sceneId}&playerId=${playerId}`);
        return { ok: true };
      } catch (joinError) {
        if (measurable()) posthog.capture(ANALYTICS_EVENTS.JoinSceneFailed, {
          ...context, error_category: errorCategory(joinError),
        });
        return { ok: false, message: getJoinErrorMessage(joinError) };
      }
    }
  };

  return {
    sceneInfo,
    playerName,
    setPlayerNameDraft,
    characterName,
    setCharacterName,
    isJoining,
    error,
    alreadyJoined,
    onForgetGuest: seat ? forgetSeat : undefined,
    handleJoin,
    user,
  };
}
