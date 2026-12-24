import { useState } from "react";
import { useMutation } from "convex/react";
import { usePostHog } from "@posthog/react";
import { ConvexError } from "convex/values";
import { toast } from "sonner";

import { api } from "../../../../../../convex/_generated/api";
import type { Id } from "../../../../../../convex/_generated/dataModel";
import { ActiveInviteLink } from "@/components/organisms/PlayersSheet/components/InviteLinkSection/components/ActiveInviteLink";
import { GenerateInvitePrompt } from "@/components/organisms/PlayersSheet/components/InviteLinkSection/components/GenerateInvitePrompt";
import { ANALYTICS_EVENTS } from "@/lib/analytics";
import { describeMutationError } from "@/lib/effects/errors";

const showInviteError = (error: unknown) => {
  toast.error(error instanceof ConvexError
    ? describeMutationError(error)
    : "Invite link not updated. Check your connection and try again.");
};

interface InviteLinkSectionProps {
  sceneId: Id<"scenes">;
  creatorId: string;
  existingInviteCode: string | undefined;
}

export function InviteLinkSection({
  sceneId,
  creatorId,
  existingInviteCode,
}: InviteLinkSectionProps) {
  const posthog = usePostHog();
  const createInviteCode = useMutation(api.players.createInviteCode);
  const regenerateInviteCode = useMutation(api.players.regenerateInviteCode);
  const [copied, setCopied] = useState(false);
  const inviteUrl = existingInviteCode
    ? `${window.location.origin}/join/${existingInviteCode}`
    : null;

  if (!existingInviteCode || !inviteUrl) {
    return (
      <GenerateInvitePrompt
        onGenerate={() => {
          void createInviteCode({ sceneId, creatorId }).catch(showInviteError);
          posthog.capture(ANALYTICS_EVENTS.PlayersInviteGenerated);
        }}
      />
    );
  }

  return (
    <ActiveInviteLink
      inviteUrl={inviteUrl}
      copied={copied}
      onCopy={() => {
        void navigator.clipboard.writeText(inviteUrl);
        posthog.capture(ANALYTICS_EVENTS.PlayersInviteLinkCopied);
        setCopied(true);
        setTimeout(() => setCopied(false), 2000);
      }}
      onRegenerate={() => {
        void regenerateInviteCode({ sceneId, creatorId }).catch(showInviteError);
        posthog.capture(ANALYTICS_EVENTS.PlayersInviteRegenerated);
      }}
    />
  );
}
