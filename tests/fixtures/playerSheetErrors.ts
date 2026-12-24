import { mock } from "bun:test";
import assert from "node:assert/strict";
import { getFunctionName, type FunctionReference } from "convex/server";
import { ConvexError } from "convex/values";

// Separate process: the real player and invite controls run against a backend that rejects.
Object.assign(globalThis, { window: { location: { origin: "https://test.invalid" } } });
const calls: string[] = [];
const toasts: string[] = [];
const unhandled: unknown[] = [];
let failure: Error = new Error("not set");
process.on("unhandledRejection", (error) => { unhandled.push(error); });
mock.module("convex/react", () => ({
  useMutation: (mutation: FunctionReference<"mutation">) => async () => { calls.push(getFunctionName(mutation)); throw failure; },
}));
mock.module("@posthog/react", () => ({ usePostHog: () => ({ capture() {} }) }));
mock.module("sonner", () => ({ toast: { error: (message: string) => { toasts.push(message); } } }));
mock.module("../../src/lib/analytics", () => ({ ANALYTICS_EVENTS: {} }));
const inviteActions: Array<() => void> = [];
const base = "../../src/components/organisms/PlayersSheet/components";
/** Collects every control except copying, which sends nothing to the backend. */
const capture = (props: Record<string, unknown>) => {
  for (const [name, value] of Object.entries(props)) {
    if (typeof value === "function" && name !== "onCopy") inviteActions.push(() => { value(); });
  }
  return null;
};
mock.module(`${base}/InviteLinkSection/components/ActiveInviteLink`, () => ({ ActiveInviteLink: capture }));
mock.module(`${base}/InviteLinkSection/components/GenerateInvitePrompt`, () => ({ GenerateInvitePrompt: capture }));

const { createElement } = await import("react");
const { renderToStaticMarkup } = await import("react-dom/server");
const { InviteLinkSection } = await import("../../src/components/organisms/PlayersSheet/components/InviteLinkSection/InviteLinkSection");
const { usePlayerCardActions } = await import("../../src/components/organisms/PlayersSheet/components/PlayerCard/hooks/usePlayerCardActions");

const scene = { sceneId: "scene" as never, creatorId: "dm" };
const card: { remove?: () => void } = {};
function Card() {
  Object.assign(card, usePlayerCardActions({ ...scene, isActive: false, player: { id: "p", playerName: "Player", characterName: "Hero", tokenInstanceIds: [] } }));
  return null;
}
renderToStaticMarkup(createElement(Card));
for (const existingInviteCode of [undefined, "code"]) renderToStaticMarkup(createElement(InviteLinkSection, { ...scene, existingInviteCode }));

const actions = [() => card.remove!(), ...inviteActions];
const called = new Set<string>();
for (const run of actions) {
  for (const [error, message] of [
    [new ConvexError({ kind: "RateLimited", retryAfter: 9000, message: "Too many changes at once. Try again in 9 seconds." }), /^Too many changes at once\. Try again in 9 seconds\.$/],
    [new Error("[CONVEX M(players)] Server Error"), /^(?!.*CONVEX).*try again\.$/i],
  ] as const) {
    failure = error;
    calls.length = toasts.length = 0;
    run();
    await new Promise((done) => setTimeout(done, 10));
    assert.equal(calls.length, 1);
    called.add(calls[0]);
    assert.equal(toasts.length, 1, calls[0]);
    assert.match(toasts[0], message);
  }
}
for (const name of ["removePlayer", "createInviteCode", "regenerateInviteCode"]) assert.ok(called.has(`players:${name}`), name);
assert.deepEqual(unhandled, []);
console.log("Player sheet errors verified.");
