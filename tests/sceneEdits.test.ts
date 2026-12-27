import { afterEach, expect, test } from "bun:test";
import { convexTest } from "convex-test";
import { api } from "../convex/_generated/api";
import schema from "../convex/schema";
import { computeStateHash, listEdits } from "../src/stores/lightStore/helpers";
import { registerRateLimiter } from "./helpers/rateLimiter";

const modules = {
  "../convex/_generated/server.ts": () => import("../convex/_generated/server"),
  "../convex/players.ts": () => import("../convex/players"),
  "../convex/scenes.ts": () => import("../convex/scenes"),
};
afterEach(() => { delete process.env.SPLIT_TOKEN_MOVES; });

const light = (id: string, change: object = {}) => ({ id, type: "radial" as const, x: 0, y: 0, radius: 1, color: "#ffffff", intensity: 1, ...change });
const token = (id: string, change: object = {}) => ({ id, templateId: "template", x: 0, y: 0, ...change });
const content = { lights: [light("a"), light("b")], mirrors: [{ id: "m", x1: 0, y1: 0, x2: 1, y2: 1 }], effects: [], tokenTemplates: [], tokens: [token("hero"), token("goblin")] };
type Content = Omit<typeof content, "lights" | "tokens"> & { lights: ReturnType<typeof light>[]; tokens: ReturnType<typeof token>[] };
const hash = (scene: Content) => computeStateHash(scene.lights, scene.mirrors as never, scene.effects, scene.tokenTemplates, scene.tokens as never);

async function setup(stored: object = {}) {
  const t = convexTest(schema, modules);
  await registerRateLimiter(t);
  const sceneId = await t.run((ctx) => ctx.db.insert("scenes", {
    creatorId: "dm", name: "Table", mapUrl: "https://example.com/map.png", ...content, presets: [], updatedAt: 1,
    players: [{ id: "p", clerkUserId: "player", playerName: "Player", characterName: "Hero", tokenInstanceIds: ["hero"] }], activePlayerIds: ["p"], ...stored,
  }));
  const dm = t.withIdentity({ subject: "dm" });
  /** A tab with the scene as it was when the tab opened. Its saves finish before the next one. */
  const openTab = () => {
    let known: Content = content;
    return async (next: Partial<Content>) => {
      const scene = { ...known, ...next };
      const edits = listEdits([hash(known)], hash(scene));
      known = scene;
      return await dm.mutation(api.scenes.update, { id: sceneId, creatorId: "dm", ...scene, edits });
    };
  };
  const seen = async () => (await dm.query(api.scenes.getById, { id: sceneId }))!;
  const move = (x: number) => t.withIdentity({ subject: "player" }).mutation(api.players.moveToken, { sceneId, playerId: "p", tokenId: "hero", x, y: 0 });
  return { t, dm, sceneId, openTab, seen, move };
}

for (const split of [undefined, "true"]) {
  test(`two tabs keep each other's changes, token moves ${split ? "apart" : "in the scene"}`, async () => {
    if (split) process.env.SPLIT_TOKEN_MOVES = split;
    const { openTab, seen } = await setup();
    const [first, second] = [openTab(), openTab()];
    expect(await first({ lights: [light("a", { x: 5 }), light("b"), light("new")], tokens: [token("hero"), token("goblin", { x: 7 })] })).toBe(false);
    // The second tab still shows the old lights and token. It recolors one light, removes the other and adds a token.
    expect(await second({ lights: [light("a", { color: "#ff0000" })], tokens: [token("hero"), token("goblin"), token("orc")] })).toBe(true);
    const scene = await seen();
    expect(scene.lights).toEqual([light("a", { x: 5, color: "#ff0000" }), light("new")]);
    expect(scene.tokens).toEqual([token("hero"), token("goblin", { x: 7 }), token("orc")]);
    // The first tab does not bring back what the second one removed.
    expect(await first({ mirrors: [] })).toBe(true);
    expect((await seen()).lights.map(({ id }) => id)).toEqual(["a", "new"]);
    expect((await seen()).mirrors).toEqual([]);
  });

  test(`a save keeps a player's move without calling it another tab's, token moves ${split ? "apart" : "in the scene"}`, async () => {
    if (split) process.env.SPLIT_TOKEN_MOVES = split;
    const { openTab, seen, move } = await setup();
    const save = openTab();
    await move(9);
    expect(await save({ tokens: [token("hero"), token("goblin", { x: 3 })] })).toBe(false);
    expect(await save({ lights: [light("b")] })).toBe(false);
    expect((await seen()).tokens).toEqual([token("hero", { x: 9 }), token("goblin", { x: 3 })]);
  });
}

test("with one tab, exactly what it sends is stored, in its order", async () => {
  const { openTab, seen } = await setup();
  const save = openTab();
  const lights = [light("c"), light("b", { hidden: true }), light("a")];
  expect(await save({ lights })).toBe(false);
  expect((await seen()).lights).toEqual(lights);
  expect(await save({ lights: [light("b"), light("a")] })).toBe(false);
  expect((await seen()).lights).toEqual([light("b"), light("a")]);
});

test("the newest edit of one field wins, and an edited item that was removed elsewhere stays", async () => {
  const { openTab, seen } = await setup();
  const [first, second] = [openTab(), openTab()];
  await first({ lights: [light("a", { x: 5 })] });
  await second({ lights: [light("a", { x: 6 }), light("b", { x: 6 })] });
  expect((await seen()).lights).toEqual([light("a", { x: 6 }), light("b", { x: 6 })]);
});

test("a save without a list of edits is stored as sent, for tabs from before it existed", async () => {
  const { dm, sceneId, seen } = await setup();
  expect(await dm.mutation(api.scenes.update, { id: sceneId, creatorId: "dm", ...content, lights: [] })).toBe(false);
  expect((await seen()).lights).toEqual([]);
});

test("a stored effect that is no longer valid does not block saves", async () => {
  const invalid = { id: "old", effectId: "effect", version: 1, x: 0, y: 0, radius: -5, rotation: 0, params: {} };
  const { openTab, seen } = await setup({ effects: [invalid] });
  expect(await openTab()({ lights: [light("a")] })).toBe(false);
  expect((await seen()).effects).toEqual([]);
});

test("edits are listed against every state that the server may have", () => {
  const states = [content, { ...content, lights: [light("a", { x: 1 }), light("b")] }];
  // Undone while its save is on its way: the undo is an edit too.
  expect(listEdits(states.map(hash), hash(content))).toEqual([{ id: "a", fields: ["x"] }]);
  expect(listEdits([hash(content)], hash({ ...content, lights: [light("b", { hidden: true })] })))
    .toEqual([{ id: "a", fields: Object.keys(light("a")) }, { id: "b", fields: ["hidden"] }]);
  expect(listEdits([hash(content)], hash(content))).toEqual([]);
});
