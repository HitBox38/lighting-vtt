import type { CaptureResult, PostHog, PostHogConfig } from "posthog-js";
import type { CookieConsent } from "@/stores/cookieConsentStore";

/** No SDK initialization, requests, or analytics storage before consent. */
export function createPostHogConsentController(
  client: PostHog,
  apiKey: string | undefined,
  options: Partial<PostHogConfig>,
) {
  let initialized = client.__loaded;
  let currentConsent: CookieConsent | undefined;
  let pageReady = false;
  const filters = options.before_send
    ? Array.isArray(options.before_send) ? options.before_send : [options.before_send]
    : [];
  const beforeSend: NonNullable<PostHogConfig["before_send"]> = (event) => {
    if (currentConsent !== "accepted") return null;
    // Preserve privacy filtering (including events it drops) after the consent gate.
    let filtered: CaptureResult | null = event;
    for (const filter of filters) {
      if (filtered === null) return null;
      filtered = filter(filtered);
    }
    return filtered;
  };

  // Replay and surveys download extra scripts, so they need both consent and a loaded page.
  const syncExtensions = () => {
    const allowed = pageReady && currentConsent === "accepted";
    client.set_config({
      disable_session_recording: !allowed || (options.disable_session_recording ?? false),
      disable_surveys: !allowed || (options.disable_surveys ?? false),
    });
  };

  const applyConsent = (consent: CookieConsent) => {
    if (consent === currentConsent) return;
    currentConsent = consent;

    if (consent !== "accepted") {
      if (initialized) {
        client.opt_out_capturing();
        syncExtensions();
      }
      return;
    }

    if (!apiKey) return;
    if (!initialized) {
      client.init(apiKey, {
        ...options,
        capture_pageview: false, // React Router owns pageviews.
        opt_out_capturing_by_default: true,
        opt_out_persistence_by_default: true,
        before_send: beforeSend,
        disable_session_recording: true,
        disable_surveys: true,
        // The SDK ignores the remote surveys setting while surveys are disabled,
        // so without this they would stay off after disable_surveys is lifted.
        advanced_enable_surveys: true,
      });
      initialized = true;
    }
    // Refresh the consent guard when Vite reuses an initialized SDK during HMR.
    client.set_config({ before_send: beforeSend });
    client.opt_in_capturing({ captureEventName: false });
    syncExtensions();
  };

  return {
    applyConsent,
    /** Call once the page has loaded, to allow replay and surveys. */
    markPageReady() {
      pageReady = true;
      if (initialized) syncExtensions();
    },
  };
}
