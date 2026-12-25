import { mock } from "bun:test";
import assert from "node:assert/strict";
import { getFunctionName, type FunctionReference } from "convex/server";
import { createTestContainer } from "./reactDom";

// Separate process: the real scene page, query hook and store run in React against answers set below.
type Request = { query: FunctionReference<"query">; args: Record<string, unknown> };
const container = createTestContainer("/scene?id=a");
Object.assign(globalThis, {
  IS_REACT_ACT_ENVIRONMENT: false,
  BroadcastChannel: class { addEventListener() {} removeEventListener() {} postMessage() {} },
});
let search = "";
let answers: Record<string, unknown> = {};
let asked: Record<string, Record<string, unknown>> = {};
const answer = ({ query, args }: Request) => answers[`${getFunctionName(query)}:${args.id ?? args.sceneId}`];
mock.module("convex/react", () => ({
  useConvexAuth: () => ({ isLoading: false }),
  useQueries: (requests: Record<string, Request>) => {
    // The scene is asked first in every render.
    if ("scene" in requests) asked = {};
    for (const { query, args } of Object.values(requests)) asked[getFunctionName(query)] = args;
    return Object.fromEntries(Object.entries(requests).map(([key, request]) => [key, answer(request)]));
  },
  useQuery: (_query: unknown, args: unknown) => args === "skip" ? undefined : answers.whole,
}));
mock.module("sonner", () => ({ toast: { error() {} } }));
mock.module("react-router-dom", () => ({ useSearchParams: () => [new URLSearchParams(search)] }));
mock.module("../../src/lib/convex", () => ({ convexClient: { mutation: async () => {} } }));
mock.module("../../src/components/templates/GameCanvas", () => ({ GameCanvas: () => null }));
mock.module("../../src/components/organisms/RemotePlayerHud", () => ({ RemotePlayerHud: () => null }));
mock.module("../../src/pages/ScenePage/hooks/useSceneAnalytics", () => ({ useSceneAnalytics() {} }));
mock.module("../../src/pages/ScenePage/hooks/useDmOnline", () => ({ useDmOnline: () => true }));

const { createElement } = await import("react");
const { flushSync } = await import("react-dom");
const { createRoot } = await import("react-dom/client");
const { ScenePage } = await import("../../src/pages/ScenePage/ScenePage");
const { useLightStore } = await import("../../src/stores/lightStore/lightStore");

const shown = () => `${useLightStore.getState().sceneId}:${useLightStore.getState().presets.map(({ id }) => id).join()}`;
const history: string[] = [];
useLightStore.subscribe(() => { if (history.at(-1) !== shown()) history.push(shown()); });
const root = createRoot(container as unknown as Element);
const settle = () => new Promise((done) => setTimeout(done, 20));
const render = async (page: string, next: typeof answers) => {
  search = page;
  answers = next;
  flushSync(() => root.render(createElement(ScenePage)));
  await settle();
};
const asksPresets = () => "scenes:getPresets" in asked;
const preset = (id: string) => ({ id, name: id, lights: [], mirrors: [], effects: [] });
const scene = (id: string, updatedAt = 1, isCreator = true) => ({
  _id: id, creatorId: "dm", isCreator, updatedAt, mapUrl: "map", lights: [], mirrors: [], effects: [], presets: [] as object[], tokenTemplates: [], tokens: [], players: [],
});
const lean = (id: string, updatedAt?: number) => ({ [`scenes:getById:${id}`]: scene(id, updatedAt), [`players:getTokenMoves:${id}`]: null });
const presets = (id: string, ...ids: string[]) => ({ [`scenes:getPresets:${id}`]: ids.map(preset) });

await render("id=a", lean("a"));
assert.deepEqual(history, [], "the scene does not open with an empty list while the presets load");
assert.ok(asksPresets());
assert.equal(asked["scenes:getById"].presets, false);
await render("id=a", { ...lean("a"), ...presets("a", "one", "two") });
assert.deepEqual(history, ["a:one,two"]);
assert.ok(!asksPresets(), "a loaded scene does not ask again, so a change does not read the scene twice");
await render("id=a", lean("a", 2));
assert.deepEqual(history, ["a:one,two"], "later changes keep the presets");

await render("id=b", { ...lean("b"), ...presets("b", "three") });
await render("id=b", lean("b", 2));
assert.deepEqual(history, ["a:one,two", "b:three"], "another scene opens with its own presets");

await render("id=a&isGM=false", { ...lean("a", 3), ...presets("a", "one") });
await render("id=a", lean("a", 3));
assert.equal(shown(), "a:one", "the DM's page has them after going back from the Player View window");

await render("id=b&playerId=p", { "scenes:getById:b": { ...scene("b"), presets: [preset("three")] }, "players:getTokenMoves:b": null });
assert.ok(!asksPresets() && !("presets" in asked["scenes:getById"]), "a player link costs no extra query");
assert.equal(shown(), "b:three");

const joined = { "scenes:getById:c": scene("c", 1, false), "players:getTokenMoves:c": null };
await render("id=c", {});
assert.ok(asksPresets(), "the presets are asked together with the scene");
await render("id=c", joined);
assert.ok(!asksPresets(), "a player without a player link stops asking");
await render("id=c", { "scenes:getById:c": null });
assert.ok(!asksPresets(), "so does someone who may not see the scene");
await render("id=c", lean("c", 2));
assert.ok(asksPresets(), "signing in as the creator asks again");
await render("id=c", { ...lean("c", 2), ...presets("c", "four") });
assert.equal(shown(), "c:four");

await render("id=a", { ...lean("a"), "scenes:getPresets:a": new Error("missing"), whole: { ...scene("a"), presets: [preset("old")] } });
assert.equal(shown(), "a:old", "an older server still gives the presets with the scene");
console.log("Scene presets verified");
process.exit(0);
