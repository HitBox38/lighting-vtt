import { mock } from "bun:test";
import assert from "node:assert/strict";

// Separate process: a player who is already in the scene opens its invite link again.
Object.assign(globalThis, { window: { location: { origin: "https://test.invalid", search: "", pathname: "/join/code" } } });
const joins: Array<Record<string, unknown>> = [];
const visited: string[] = [];
let alreadyJoined = true;
const auth = { isLoading: false, isAuthenticated: true };
mock.module("convex/react", () => ({
  useConvexAuth: () => auth,
  useQuery: () => ({ _id: "scene", name: "Temple", dmOnline: true, alreadyJoined }),
  useMutation: () => async (args: Record<string, unknown>) => { joins.push(args); return "player"; },
}));
mock.module("@clerk/react", () => ({ useUser: () => ({ user: { id: "me", fullName: null, firstName: null } }) }));
mock.module("@posthog/react", () => ({ usePostHog: () => ({ capture() {} }) }));
mock.module("../../src/lib/analytics", () => ({ ANALYTICS_EVENTS: {}, errorCategory: () => "other", setSceneEntrySource() {} }));
mock.module("../../src/lib/analyticsOperation", () => ({ analyticsOperationGuard: () => () => true }));
mock.module("../../src/lib/hooks/useAnalyticsView", () => ({ useAnalyticsReady: () => false }));
mock.module("react-router-dom", () => ({ useNavigate: () => (path: string) => { visited.push(path); }, useParams: () => ({ inviteCode: "code" }) }));

const { createElement } = await import("react");
const { renderToStaticMarkup } = await import("react-dom/server");
const { useJoinScene } = await import("../../src/pages/JoinPage/hooks/useJoinScene");

const click = async () => {
  let join: () => Promise<void> = async () => {};
  function Page() { join = useJoinScene().handleJoin; return null; }
  renderToStaticMarkup(createElement(Page));
  await join();
};

await click();
assert.equal(joins.length, 1, "rejoining works although the page asks for no names");
assert.deepEqual(visited, ["/scene?id=scene&playerId=player"]);

alreadyJoined = false;
await click();
assert.equal(joins.length, 1, "a new player still has to enter names");
console.log("Rejoin verified.");
process.exit(0);
