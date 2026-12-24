import { useAuth, useClerk } from "@clerk/react";
import { usePostHog } from "@posthog/react";
import { ArrowUpRight } from "lucide-react";
import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { ANALYTICS_EVENTS } from "@/lib/analytics";
import type { SceneDraft } from "./draft";

const SaveDialog = lazy(() => import("./SaveDialog"));
const RETURN_HASH = "#continue-scene";

/** Mount even when there is no local file so a full-page OAuth return works. */
export function SaveScene({ draft, className, onResume }: {
  draft: SceneDraft | null;
  className?: string;
  onResume: (scene?: SceneDraft) => void;
}) {
  const { isLoaded, isSignedIn } = useAuth();
  const clerk = useClerk();
  const posthog = usePostHog();
  const { hash, pathname, search } = useLocation();
  const navigate = useNavigate();
  const [selected, setSelected] = useState<SceneDraft | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const returning = hash === RETURN_HASH;
  const pending = useRef(0);
  useEffect(() => () => { pending.current++; }, [draft?.file]);

  const continueScene = async () => {
    if (!draft || !isLoaded || busy) return;
    setError(false);
    posthog.capture(ANALYTICS_EVENTS.LandingCtaClicked, {
      placement: "map", action: isSignedIn ? "create_scene" : "sign_up",
    });
    if (isSignedIn) {
      setSelected(draft);
      return;
    }
    const ticket = ++pending.current;
    setBusy(true);
    try {
      const { stageDraft } = await import("./draft");
      if (ticket !== pending.current) return;
      await stageDraft(draft);
      if (ticket !== pending.current) return;
      const target = "/" + RETURN_HASH;
      clerk.openSignUp({ forceRedirectUrl: target, signInForceRedirectUrl: target });
    } catch {
      setError(true);
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      {draft && (
        <button type="button" disabled={!isLoaded || busy} onClick={continueScene} className={className}>
          {busy ? "Preparing map…" : "Continue with this map"} <ArrowUpRight aria-hidden="true" size={16} />
        </button>
      )}
      {error && draft && <p role="alert">This tab couldn’t keep your draft. Allow site storage or sign in first, then choose your map again.</p>}
      {(selected || returning) && isLoaded && isSignedIn && (
        <Suspense fallback={<p role="status">Opening your map…</p>}>
          <SaveDialog draft={selected ?? draft} onClose={restored => {
            setSelected(null);
            if (returning) {
              void navigate(pathname + search + "#try-map", { replace: true, preventScrollReset: true });
              onResume(restored);
            }
          }} />
        </Suspense>
      )}
    </>
  );
}
