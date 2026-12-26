import { usePostHog } from "@posthog/react";
import { ArrowDown, Dices } from "lucide-react";
import { ANALYTICS_EVENTS } from "@/lib/analytics";
import { LandingAction } from "../LandingAction";
import { Encounter } from "./Encounter";
import "./hero.css";

export function HeroSection({ hasMap, onPortalChange }: { hasMap: boolean; onPortalChange(open: boolean): void }) {
  const posthog = usePostHog();
  return (
    <section className="living-table" aria-labelledby="hero-title">
      <div className="table-copy">
        <p className="table-kicker">
          <Dices size={19} aria-hidden="true" />
          For DMs around a real table
        </p>
        <h1 id="hero-title">
          You control
          <br />
          the <em>light.</em>
        </h1>
        <p className="table-intro">
          Light a battlemap in your browser. Keep the controls on your laptop and send the adventure to your TV.
        </p>
        <div className="table-actions">
          <LandingAction placement="hero" hasMap={hasMap} />
          <a
            href="#how-it-works"
            onClick={() =>
              posthog.capture(ANALYTICS_EVENTS.LandingCtaClicked, {
                placement: "hero",
                action: "how_it_works",
              })
            }
          >
            See how it works
            <ArrowDown size={16} aria-hidden="true" />
          </a>
        </div>
      </div>
      <Encounter onPortalChange={onPortalChange} />
    </section>
  );
}
