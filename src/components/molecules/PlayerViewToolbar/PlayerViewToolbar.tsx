import { usePostHog } from "@posthog/react";
import { ANALYTICS_EVENTS } from "@/lib/analytics";
import { Monitor } from "lucide-react";
import { useLocation } from "react-router-dom";

import { Button } from "@/components/ui/button";

export const PlayerViewToolbar = () => {
  const location = useLocation();
  const posthog = usePostHog();

  const handleOpenPlayerView = () => {
    const url = new URL(`${window.location.origin}/scene`);
    const params = new URLSearchParams(location.search);
    params.set("isGM", "false");
    url.search = params.toString();
    posthog.capture(ANALYTICS_EVENTS.PlayerViewOpenRequested);
    window.open(url.toString(), "_blank", "noopener,noreferrer");
  };

  return (
    <Button size="sm" variant="ghost" title="Open player view in new window" onClick={handleOpenPlayerView}>
      <Monitor className="size-4" />
      Player View
    </Button>
  );
};
