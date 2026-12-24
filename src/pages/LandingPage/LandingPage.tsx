import { useEffect, useState } from "react";
import { useAnalyticsView } from "@/lib/hooks/useAnalyticsView";
import { ANALYTICS_EVENTS } from "@/lib/analytics";
import { HeroSection } from "./components/HeroSection";
import { LandingHeader } from "./components/LandingHeader";
import { ProductShowcase } from "./components/ProductShowcase";
import { LandingStory, LandingFooter } from "./components/LandingStory";
import { publicPageStyles } from "@/lib/publicPageStyles";
import { CookiePreferences } from "@/components/organisms/CookieConsent/CookieConsent";
import { useCookieConsentStore } from "@/stores/cookieConsentStore";
import { MirrorChamber } from "./components/MirrorChamber";
import { MapStudio } from "./components/MapStudio";
import "./landing.css";

export function LandingPage() {
  useAnalyticsView(ANALYTICS_EVENTS.ActivationLandingViewed, "landing");
  const firstVisit = useCookieConsentStore(state => state.consent === null);
  const [hasMap, setHasMap] = useState(false);
  const [portalOpen, setPortalOpen] = useState(false);

  // On a cold visit the browser resolves fragments before React adds these sections.
  useEffect(() => {
    const id = window.location.hash.slice(1);
    if (!["how-it-works", "mirror", "try-map", "faq"].includes(id)) return;
    const frame = requestAnimationFrame(() => {
      if (window.scrollY === 0) document.getElementById(id)?.scrollIntoView({ behavior: "instant" });
    });
    return () => cancelAnimationFrame(frame);
  }, []);

  return (
    <div className={`${publicPageStyles} table-page${firstVisit ? " table-first-visit" : ""}`}>
      <a href="#landing-main" className="fixed top-2 left-2 z-100 -translate-y-[150%] bg-(--lp-text) p-3 text-(--lp-bg) focus:translate-y-0">
        Skip to content
      </a>
      <LandingHeader />
      <main id="landing-main" tabIndex={-1}>
        <HeroSection hasMap={hasMap} onPortalChange={setPortalOpen} />
        {firstVisit && (
          <aside id="cookie-consent" aria-label="Cookie choices" className="table-consent mobile-page ph-no-capture">
            <div className="table-wrap">
              <CookiePreferences compact onComplete={() => {}} />
            </div>
          </aside>
        )}
        <ProductShowcase portalOpen={portalOpen} />
        <MirrorChamber />
        <MapStudio onCustomMap={setHasMap} />
        <LandingStory hasMap={hasMap} />
      </main>
      <LandingFooter />
    </div>
  );
}
