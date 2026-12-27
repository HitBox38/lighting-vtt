import { AnalyticsIdentity } from "./components/atoms/AnalyticsIdentity";
import { analyticsEnabled, appRelease } from "./lib/analyticsContext";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { ClerkProvider } from "@clerk/react";
import { shadcn } from "@clerk/ui/themes";
import { ConvexProviderWithClerk } from "convex/react-clerk";
import { createBrowserRouter, RouterProvider } from "react-router-dom";
import "./index.css";
import App from "./App.tsx";
import { ThemeProvider } from "@/components/atoms/ThemeProvider";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { PostHogProvider } from "@posthog/react";
import posthog from "posthog-js";
import { convexClient } from "./lib/convex";
import { useConvexAuthFromClerk } from "./lib/convexAuth";
import { createPostHogConsentController } from "./lib/posthogConsent";
import { COOKIE_CONSENT_KEY, readCookieConsent, useCookieConsentStore } from "./stores/cookieConsentStore";
import { createAnalyticsPrivacyOptions } from "./lib/analyticsPrivacy";
import { afterPageLoad } from "./lib/afterPageLoad";
import { lazyClerkUi } from "./lib/lazyClerkUi";

const publishableKey = import.meta.env.VITE_CLERK_PUBLISHABLE_KEY;
if (!publishableKey) {
  throw new Error("Missing Clerk Publishable Key");
}

const options = {
  ...createAnalyticsPrivacyOptions(),
  api_host: import.meta.env.VITE_PUBLIC_POSTHOG_HOST,
  ui_host: "https://eu.posthog.com",
  defaults: "2026-01-30",
  // The id PostHog injects into a cached script can be from an older release. Same name as in scripts/upload-sourcemaps.ts.
  error_tracking: { release: { name: "lighting-vtt", version: appRelease() } },
} as const;

// Apply consent before any React effects can capture analytics.
const { applyConsent: applyAnalyticsConsent, markPageReady } = createPostHogConsentController(posthog, analyticsEnabled() ? import.meta.env.VITE_PUBLIC_POSTHOG_KEY : undefined, options);
applyAnalyticsConsent(useCookieConsentStore.getState().consent);
// Keep optional replay and survey downloads out of the initial page load.
const cancelPageReady = afterPageLoad(markPageReady);
const unsubscribeConsent = useCookieConsentStore.subscribe((state) => applyAnalyticsConsent(state.consent));
const syncCookieConsent = (event: StorageEvent) => {
  if (event.key === COOKIE_CONSENT_KEY || event.key === null) {
    useCookieConsentStore.setState({ consent: readCookieConsent() });
  }
};
window.addEventListener("storage", syncCookieConsent);
if (import.meta.hot) {
  import.meta.hot.dispose(() => {
    cancelPageReady();
    unsubscribeConsent();
    window.removeEventListener("storage", syncCookieConsent);
  });
}

const queryClient = new QueryClient();
const router = createBrowserRouter([{ path: "*", element: <App /> }]);

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <PostHogProvider client={posthog}>
      <ThemeProvider>
        <ClerkProvider
          publishableKey={publishableKey}
          ui={lazyClerkUi}
          appearance={{
            theme: shadcn,
            options: {
              privacyPageUrl: "/privacy",
              termsPageUrl: "/terms",
            },
          }}>
          <AnalyticsIdentity />
          <ConvexProviderWithClerk client={convexClient} useAuth={useConvexAuthFromClerk}>
            <QueryClientProvider client={queryClient}>
              <RouterProvider router={router}/>
            </QueryClientProvider>
          </ConvexProviderWithClerk>
        </ClerkProvider>
      </ThemeProvider>
    </PostHogProvider>
  </StrictMode>,
);
