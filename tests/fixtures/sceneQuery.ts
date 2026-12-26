import { mock } from "bun:test";
import assert from "node:assert/strict";
import { getFunctionName, type FunctionReference } from "convex/server";

type Queries = Record<string, { query: FunctionReference<"query">; args: Record<string, unknown> }>;
let answers: Record<string, unknown> = {};
mock.module("convex/react", () => ({
  useConvexAuth: () => ({ isLoading: false }),
  useQueries: (queries: Queries) => Object.fromEntries(Object.entries(queries).map(([key, { query }]) => [key, answers[getFunctionName(query)]])),
  useQuery: (_query: unknown, args: unknown) => args === "skip" ? undefined : answers.whole,
}));

const { createElement } = await import("react");
const { renderToStaticMarkup } = await import("react-dom/server");
const { useSceneQuery } = await import("../../src/lib/hooks/useSceneQuery");

const read = (next: typeof answers) => {
  answers = next;
  let result: unknown;
  function Page() { result = useSceneQuery("scene"); return null; }
  renderToStaticMarkup(createElement(Page));
  return result;
};
const scene = (x: number, updatedAt = 1) => ({ updatedAt, tokens: [{ id: "hero", x, y: 0 }] });
const moves = { updatedAt: 2, moved: [{ id: "hero", x: 5, y: 0, from: { x: 0, y: 0 } }] };

assert.equal(read({ "scenes:getById": scene(0) }), undefined, "old positions are never shown while the moves load");
assert.deepEqual(read({ "scenes:getById": scene(0), "players:getTokenMoves": null }), scene(0));
assert.deepEqual(read({ "scenes:getById": scene(0), "players:getTokenMoves": moves }), scene(5, 2));
assert.deepEqual(read({ "scenes:getById": scene(7, 3), "players:getTokenMoves": moves }), scene(7, 3), "a scene that has another position wins");
assert.deepEqual(read({ "scenes:getById": scene(0, 3), "players:getTokenMoves": moves }), scene(5, 3), "any other newer scene keeps the move");
assert.equal(read({ "scenes:getById": null }), null, "an unavailable scene is reported at once");
assert.deepEqual(read({ "scenes:getById": new Error("ArgumentValidationError"), "players:getTokenMoves": new Error("missing"), whole: scene(8) }), scene(8));
console.log("Scene query verified");
