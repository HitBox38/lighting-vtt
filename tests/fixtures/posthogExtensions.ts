import assert from "node:assert/strict";
import type { PostHog as PostHogClient } from "posthog-js";

// The smallest browser the SDK's own script loader needs. Like index.html, the
// page already contains an inline script, whose src is empty.
type FakeScript = { src: string; crossOrigin: string | null; integrity: string; nonce: string; getAttribute: () => null; addEventListener: () => void };
const createScript = (): FakeScript => ({ src: "", crossOrigin: null, integrity: "", nonce: "", getAttribute: () => null, addEventListener() {} });
let scripts: FakeScript[] = [];
const append = (script: FakeScript) => { scripts.push(script); };
const storage = () => {
  const values = new Map<string, string>();
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value); },
    removeItem: (key: string) => { values.delete(key); },
    key: (index: number) => [...values.keys()][index] ?? null,
    get length() { return values.size; },
  };
};
const location = new URL("https://table.example/library");
Object.assign(globalThis, {
  window: globalThis,
  location,
  localStorage: storage(),
  sessionStorage: storage(),
  addEventListener() {},
  removeEventListener() {},
  document: {
    readyState: "complete", visibilityState: "visible", cookie: "", referrer: "", title: "", URL: location.href, location,
    documentElement: {}, head: { appendChild: append }, body: { appendChild: append },
    createElement: createScript,
    querySelector: () => null,
    querySelectorAll: (selector: string) => selector === "script" ? scripts : [],
    addEventListener() {}, removeEventListener() {},
  },
});

const { PostHog } = await import("posthog-js");
const { createPostHogConsentController } = await import("../../src/lib/posthogConsent");

const settle = () => Bun.sleep(20);
const requested = () => scripts.map((script) => script.src.match(/\/([\w-]+)\.js/)?.[1])
  .filter((name) => name === "surveys" || name?.includes("recorder")).sort();

function visit() {
  scripts = [createScript()];
  const client: PostHogClient = new PostHog();
  let configRequests = 0;
  // Answer at the network boundary; nothing leaves the test.
  client._send_request = (request) => {
    if (!new URL(request.url!).pathname.endsWith("/config")) return;
    configRequests++;
    request.callback?.({ statusCode: 200, json: { surveys: true, sessionRecording: { endpoint: "/s/" }, hasFeatureFlags: false } });
  };
  const controller = createPostHogConsentController(client, "phc_test_only", {
    api_host: "https://analytics.example", persistence: "memory", autocapture: false, capture_performance: false,
    capture_dead_clicks: false, capture_exceptions: false, capture_heatmaps: false,
  });
  return { ...controller, configRequests: () => configRequests };
}

const returning = visit();
returning.applyConsent("accepted");
await settle();
assert.equal(returning.configRequests(), 1, "the remote config arrived while extensions were still deferred");
assert.deepEqual(requested(), [], "nothing optional downloads before the page has loaded");
returning.markPageReady();
await settle();
assert.deepEqual(requested(), ["lazy-recorder", "surveys"], "both scripts are inserted despite the inline script");

const late = visit();
late.markPageReady();
await settle();
assert.equal(late.configRequests(), 0, "no request is made without consent");
late.applyConsent("accepted");
await settle();
assert.deepEqual(requested(), ["lazy-recorder", "surveys"], "consent after page load starts both");

const withdrawn = visit();
withdrawn.applyConsent("accepted");
await settle();
withdrawn.applyConsent("rejected");
withdrawn.markPageReady();
await settle();
assert.deepEqual(requested(), [], "consent withdrawn before page load keeps both off");

console.log("PostHog extension loading verified");
process.exit(0);
