import assert from "node:assert/strict";
import { mock } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";

// Separate process: the store must read the browser's saved choice at module initialization.
const saved = process.argv[2];
let stored = saved === "pending" ? null : saved;
Object.defineProperty(globalThis, "window", { value: {
  localStorage: {
    getItem: () => {
      if (saved === "unavailable") throw new Error("Storage blocked");
      return stored;
    },
    setItem: (_key: string, value: string) => {
      if (saved === "unavailable") throw new Error("Storage blocked");
      stored = value;
    },
  },
} });
const { CookieConsent } = await import("../../src/components/organisms/CookieConsent/CookieConsent");
const { useCookieConsentStore, readCookieConsent } = await import("../../src/stores/cookieConsentStore");
const html = renderToStaticMarkup(<MemoryRouter initialEntries={["/scene"]}><CookieConsent /></MemoryRouter>);
const floating = renderToStaticMarkup(<MemoryRouter initialEntries={["/"]}><CookieConsent /></MemoryRouter>);
assert.equal(floating, "", "the landing route owns its consent notice");

// Exercise the actual landing layout without starting Clerk or the interactive demos.
const empty = () => null;
mock.module("../../src/lib/hooks/useAnalyticsView", () => ({ useAnalyticsView() {} }));
mock.module("../../src/lib/analytics", () => ({ ANALYTICS_EVENTS: {} }));
mock.module("../../src/pages/LandingPage/components/LandingHeader", () => ({ LandingHeader: empty }));
mock.module("../../src/pages/LandingPage/components/HeroSection", () => ({ HeroSection: empty }));
mock.module("../../src/pages/LandingPage/components/ProductShowcase", () => ({ ProductShowcase: empty }));
mock.module("../../src/pages/LandingPage/components/MirrorChamber", () => ({ MirrorChamber: empty }));
mock.module("../../src/pages/LandingPage/components/MapStudio", () => ({ MapStudio: empty }));
mock.module("../../src/pages/LandingPage/components/LandingStory", () => ({ LandingStory: empty, LandingFooter: empty }));
const { LandingPage } = await import("../../src/pages/LandingPage/LandingPage");
const landing = renderToStaticMarkup(<MemoryRouter initialEntries={["/"]}><LandingPage /></MemoryRouter>);
if (saved === "accepted" || saved === "rejected") {
  assert.doesNotMatch(landing, /id="cookie-consent"/);
  assert.equal(html, "", "a persisted choice must not leave any floating cookie UI");
  assert.equal(useCookieConsentStore.getState().consent, saved);
} else {
  assert.equal(landing.match(/id="cookie-consent"/g)?.length, 1);
  assert.match(landing, /Clerk uses essential cookies for sign-in/);
  assert.match(landing, /Reject analytics/);
  assert.match(landing, /Accept analytics/);
  assert.doesNotMatch(landing, /A little about cookies/);
  assert.match(html, /A little about cookies/);
  assert.match(html, /Reject analytics/);
  assert.match(html, /Accept analytics/);
  assert.equal(useCookieConsentStore.getState().consent, null);
}
useCookieConsentStore.getState().setConsent("accepted");
assert.equal(useCookieConsentStore.getState().consent, "accepted");
if (saved !== "unavailable") assert.equal(readCookieConsent(), "accepted");
useCookieConsentStore.getState().setConsent("rejected");
assert.equal(useCookieConsentStore.getState().consent, "rejected");
if (saved !== "unavailable") assert.equal(readCookieConsent(), "rejected");
