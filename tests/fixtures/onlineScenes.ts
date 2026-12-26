import assert from "node:assert/strict";
import { mock } from "bun:test";
import { createTestContainer } from "./reactDom";

const container = createTestContainer("/library");
type Row = { sceneId: string; lastSeen: number; onlineForMs: number };
let presence: Row[] | undefined;
mock.module("convex/react", () => ({ useQuery: () => presence }));

const { act, createElement } = await import("react");
const { createRoot } = await import("react-dom/client");
const { useOnlineScenes } = await import("../../src/pages/LibraryPage/hooks/useOnlineScenes");

// The player's clock is a day ahead of the server's.
const realNow = Date.now;
Date.now = () => realNow() + 86_400_000;

let online: string[] | undefined;
const report = (scenes: Set<string> | undefined) => { online = scenes && [...scenes]; };
function Probe() {
  report(useOnlineScenes("player"));
  return null;
}
const root = createRoot(container as unknown as Element);
const receive = (rows: Row[] | undefined) => act(async () => { presence = rows; root.render(createElement(Probe)); });
const wait = (ms: number) => act(async () => { await new Promise((done) => setTimeout(done, ms)); });
const row = (sceneId: string, onlineForMs: number, lastSeen = 1): Row => ({ sceneId, lastSeen, onlineForMs });

await receive(undefined);
assert.equal(online, undefined, "loading is not the same as offline");
await receive([row("left", 0), row("leaving", 150), row("here", 60_000)]);
assert.deepEqual(online, ["leaving", "here"]);
await wait(250);
assert.deepEqual(online, ["here"], "a DM who stops sending heartbeats goes offline");
await receive([row("left", 0), row("leaving", 60_000, 2), row("here", 60_000)]);
assert.deepEqual(online, ["leaving", "here"], "a new heartbeat brings the DM back");
console.log("online scenes verified");
process.exit(0);
