import { mock } from "bun:test";
import assert from "node:assert/strict";
import { getFunctionName, type FunctionReference } from "convex/server";
import { createTestContainer, reactProps } from "./reactDom";

// Separate process: a player who is already in the scene opens its invite link again.
const container = createTestContainer("/join/code");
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
mock.module("@clerk/react", () => ({
  useUser: () => ({ user: auth.isAuthenticated ? { id: "me", fullName: null, firstName: null } : null }),
  Show: ({ when, children }: { when: string; children: unknown }) =>
    when === (auth.isAuthenticated ? "signed-in" : "signed-out") ? children : null,
  SignInButton: () => null,
}));
mock.module("@posthog/react", () => ({ usePostHog: () => ({ capture() {} }) }));
mock.module("sonner", () => ({ toast: { warning() {} } }));
mock.module("../../src/lib/analytics", () => ({ ANALYTICS_EVENTS: {}, errorCategory: () => "other", setSceneEntrySource() {} }));
mock.module("../../src/lib/analyticsOperation", () => ({ analyticsOperationGuard: () => () => true }));
mock.module("../../src/lib/hooks/useAnalyticsView", () => ({ useAnalyticsReady: () => false }));
mock.module("react-router-dom", () => ({ useNavigate: () => (path: string) => { visited.push(path); }, useParams: () => ({ inviteCode: "code" }) }));

const { act, createElement } = await import("react");
const { createRoot } = await import("react-dom/client");
const { useJoinScene } = await import("../../src/pages/JoinPage/hooks/useJoinScene");

function Rejoin() {
  const join = useJoinScene();
  return join.error ?? createElement("button", { onClick: join.handleJoin }, join.alreadyJoined ? "Rejoin" : "New");
}

const root = createRoot(container as unknown as Element);
const mountJoin = async () => {
  await act(async () => root.render(createElement(Rejoin)));
  return reactProps<{ onClick: () => Promise<void> }>(container.firstChild!).onClick;
};
const click = async () => {
  const join = await mountJoin();
  await act(async () => { await join(); });
  await act(async () => root.render(null));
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
const { clearExpiredGuestSeat, readGuestPlayerToken, rememberGuestSeat, readGuestSeat } = await import("../../src/lib/playerSession");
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
assert.equal("expiresAt" in transfers[0], false, "only the server controls the recovery window");
assert.notEqual(transfers[0].guestToken, rememberToken);
assert.equal(readGuestPlayerToken("scene", "guest"), transfers[0].guestToken);
assert.equal(visited.at(-1), "/scene?id=scene&playerId=guest");
resumeAllowed = false;
await click();
assert.equal(readGuestSeat("scene"), undefined);
assert.equal(visited.length, 2);
assert.equal(joins.length, 1, "a refused transfer never creates a duplicate");
const now = Date.now;
assert(rememberGuestSeat("scene", "guest", rememberToken));
const expiredAt = now() + 12 * 60 * 60 * 1000 + 1;
Date.now = () => expiredAt;
clearExpiredGuestSeat("scene");
Date.now = now;
assert.equal(readGuestSeat("scene"), undefined, "expired keys are removed, even if the clock moves back");

const { JoinForm } = await import("../../src/pages/JoinPage/components/JoinForm");
const choices: boolean[] = [];
await act(async () => root.render(createElement(JoinForm, {
  playerName: "Player", characterName: "Hero", isJoining: false, error: null, signedInLabel: undefined,
  onPlayerNameChange() {}, onCharacterNameChange() {}, onSubmit: (remember: boolean) => choices.push(remember),
})));
const nodes = [...container.all()];
const form = nodes.find((node) => node.nodeName === "FORM")!;
const submit = reactProps<{ onSubmit: (event: unknown) => void }>(form).onSubmit;
const buttons = nodes.filter((node) => node.nodeName === "BUTTON" && node.attributes.type === "submit");
assert.deepEqual(buttons.map((button) => button.textContent), ["Join this tab only", "Join and remember my seat"],
  "implicit Enter submits the first button and must not persist a seat");
for (const button of buttons) {
  submit({ preventDefault() {}, nativeEvent: { submitter: { getAttribute: (key: string) => button.attributes[key] } } });
}
submit({ preventDefault() {}, nativeEvent: { submitter: null } });
assert.deepEqual(choices, [false, true, false]);

// Leave an invite open across the deadline. An expired seat must not be mistaken for another tab's change.
assert(rememberGuestSeat("scene", "guest", rememberToken));
const rejoin = await mountJoin();
assert.equal(container.textContent, "Rejoin");
const requests = [joins.length, transfers.length];
const deadline = readGuestSeat("scene")!.expiresAt;
Date.now = () => deadline;
await act(async () => { await rejoin(); });
Date.now = now;
assert.match(container.textContent, /12-hour rejoin window expired/);
assert.equal(readGuestSeat("scene"), undefined);
assert.deepEqual([joins.length, transfers.length], requests, "expiry neither creates nor transfers a seat");
await act(async () => root.unmount());
console.log("Rejoin verified.");
process.exit(0);
