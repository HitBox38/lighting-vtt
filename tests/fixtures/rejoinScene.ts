import { mock } from "bun:test";
import assert from "node:assert/strict";
import { getFunctionName, type FunctionReference } from "convex/server";

// Separate process: a player who is already in the scene opens its invite link again.
Object.assign(globalThis, { window: { location: { origin: "https://test.invalid", search: "", pathname: "/join/code" } } });
const joins: Array<Record<string, unknown>> = [];
const visited: string[] = [];
let alreadyJoined = true;
const auth = { isLoading: false, isAuthenticated: true };
let resumeAllowed = true;
const transfers: Array<Record<string, unknown>> = [];
mock.module("convex/react", () => ({
  useConvexAuth: () => auth,
  useQuery: () => ({ _id: "scene", name: "Temple", dmOnline: true, alreadyJoined }),
  useMutation: (fn: FunctionReference<"mutation">) => async (args: Record<string, unknown>) => {
    if (getFunctionName(fn) === "players:resumeGuestSeat") {
      transfers.push(args);
      return resumeAllowed;
    }
    joins.push(args);
    return "player";
  },
}));
mock.module("@clerk/react", () => ({ useUser: () => ({ user: auth.isAuthenticated ? { id: "me", fullName: null, firstName: null } : null }) }));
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

function storage() {
  const values = new Map<string, string>();
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
    removeItem: (key: string) => values.delete(key),
  };
}
Object.assign(globalThis, { localStorage: storage(), sessionStorage: storage() });
const { readGuestPlayerToken, rememberGuestSeat, readGuestSeat } = await import("../../src/lib/playerSession");
const rememberToken = "d".repeat(64);
assert(rememberGuestSeat("scene", "guest", rememberToken));
assert.equal(readGuestSeat("other"), undefined);
assert.equal(readGuestPlayerToken("scene", "guest"), undefined, "the player URL alone cannot recover a guest");
await click();
assert.equal(transfers.length, 0, "account holders cannot accidentally take the guest seat");
auth.isAuthenticated = false;
await click();
assert.equal(transfers.length, 1);
assert.equal(transfers[0].rememberToken, rememberToken);
assert.equal(transfers[0].inviteCode, "code");
assert.notEqual(transfers[0].guestToken, rememberToken);
assert.equal(readGuestPlayerToken("scene", "guest"), transfers[0].guestToken);
assert.equal(visited.at(-1), "/scene?id=scene&playerId=guest");
resumeAllowed = false;
await click();
assert.equal(readGuestSeat("scene"), undefined);
assert.equal(visited.length, 2);
assert.equal(joins.length, 1, "a refused transfer never creates a duplicate");
console.log("Rejoin verified.");
process.exit(0);
