import { registerRateLimiter } from "./helpers/rateLimiter";
import { expect, test } from "bun:test";
import { convexTest } from "convex-test";
import schema from "../convex/schema";
import { api } from "../convex/_generated/api";
import type { Id } from "../convex/_generated/dataModel";
import { hashGuestPlayerToken } from "../convex/lib/playerAuth";
import { EFFECT_STARTERS } from "../shared/effectStarters";
import type { EffectInstance } from "../shared/effects";
import { getSceneCreatorId } from "../src/pages/ScenePage/helpers";
import { useTokenStore } from "../src/stores/tokenStore/tokenStore";

const modules = {
  "../convex/_generated/server.ts": () => import("../convex/_generated/server"),
  "../convex/scenes.ts": () => import("../convex/scenes"),
  "../convex/players.ts": () => import("../convex/players"),
  "../convex/effects.ts": () => import("../convex/effects"),
};

const guestToken = "a".repeat(64);
const templateFields = { borderColor: "#ffffff" };
const effectFields = { x: 1, y: 2, radius: 100, rotation: 0, params: {} };

/** Every private value contains "secret", so one substring check covers the whole response. */
async function setup() {
  const t = convexTest(schema, modules);
  await registerRateLimiter(t);
  const sceneId = await t.run(async (ctx) => {
    const id = await ctx.db.insert("scenes", {
      creatorId: "secret-dm-account", name: "Table", mapUrl: "https://example.com/map.png",
      inviteCode: "secret-invite", updatedAt: 7, dmLastSeen: 5, activePlayerIds: ["member-player"],
      lights: [
        { id: "radial", type: "radial", x: 1, y: 2, radius: 3, color: "#ffffff", intensity: 1, locked: true, hidden: false },
        { id: "conic", type: "conic", x: 1, y: 2, radius: 3, color: "#ffffff", intensity: 1, coneAngle: 1, targetX: 4, targetY: 5 },
        { id: "line", type: "line", x: 1, y: 2, radius: 3, color: "#ffffff", intensity: 1, targetX: 4, targetY: 5 },
        { id: "secret-light", type: "radial", x: 1, y: 2, radius: 3, color: "#ffffff", intensity: 1, hidden: true },
      ],
      mirrors: [
        { id: "mirror", x1: 0, y1: 1, x2: 2, y2: 3, hidden: false },
        { id: "secret-mirror", x1: 0, y1: 1, x2: 2, y2: 3, hidden: true },
      ],
      effects: [
        { id: "effect", effectId: "shown-effect", version: 1, ...effectFields },
        { id: "secret-effect", effectId: "secret-effect-ref", version: 1, ...effectFields, hidden: true },
      ],
      presets: [{ id: "secret-preset", name: "secret plan", lights: [], mirrors: [], effects: [] }],
      tokenTemplates: [
        { id: "hero", name: "Hero", imageUrl: "https://example.com/hero.png", imageKey: "hero-key", ...templateFields },
        { id: "secret-hidden", name: "secret ambusher", imageUrl: "https://example.com/secret-1.png", imageKey: "secret-key-1", ...templateFields },
        { id: "secret-unplaced", name: "secret boss", imageUrl: "https://example.com/secret-2.png", imageKey: "secret-key-2", ...templateFields },
      ],
      tokens: [
        { id: "hero-token", templateId: "hero", x: 10, y: 20, size: 30, initiative: 12, hidden: false },
        { id: "secret-token", templateId: "secret-hidden", x: 30, y: 40, hidden: true, initiative: 20 },
        { id: "secret-assigned", templateId: "hero", x: 50, y: 60, hidden: true },
      ],
      players: [
        { id: "member-player", clerkUserId: "secret-member-account", playerName: "Member", characterName: "Hero", tokenInstanceIds: ["hero-token", "secret-assigned"] },
        { id: "guest-player", playerName: "Guest", characterName: "Rogue", tokenInstanceIds: ["secret-token"] },
      ],
    });
    await ctx.db.insert("guestPlayerSessions", {
      sceneId: id, playerId: "guest-player", tokenHash: await hashGuestPlayerToken(guestToken),
    });
    return id;
  });
  const owner = t.withIdentity({ subject: "secret-dm-account" });
  const member = t.withIdentity({ subject: "secret-member-account" });
  return { t, owner, member, sceneId, guestProof: { playerId: "guest-player", guestToken } };
}

const playerView = (sceneId: Id<"scenes">) => ({
  _id: sceneId, isCreator: false, name: "Table", mapUrl: "https://example.com/map.png",
  updatedAt: 7, dmLastSeen: 5, activePlayerIds: ["member-player"], presets: [],
  lights: [
    { id: "radial", type: "radial", x: 1, y: 2, radius: 3, color: "#ffffff", intensity: 1 },
    { id: "conic", type: "conic", x: 1, y: 2, radius: 3, color: "#ffffff", intensity: 1, coneAngle: 1, targetX: 4, targetY: 5 },
    { id: "line", type: "line", x: 1, y: 2, radius: 3, color: "#ffffff", intensity: 1, targetX: 4, targetY: 5 },
  ],
  mirrors: [{ id: "mirror", x1: 0, y1: 1, x2: 2, y2: 3 }],
  effects: [{ id: "effect", effectId: "shown-effect", version: 1, ...effectFields }],
  tokenTemplates: [{ id: "hero", name: "Hero", imageUrl: "https://example.com/hero.png", imageKey: "hero-key", ...templateFields }],
  tokens: [{ id: "hero-token", templateId: "hero", x: 10, y: 20, size: 30, initiative: 12 }],
  players: [
    { id: "member-player", playerName: "Member", characterName: "Hero", tokenInstanceIds: ["hero-token"] },
    { id: "guest-player", playerName: "Guest", characterName: "Rogue", tokenInstanceIds: [] },
  ],
});

test("signed-in players and guests receive only the player view of a scene", async () => {
  const { t, member, sceneId, guestProof } = await setup();
  for (const view of [
    await member.query(api.scenes.getById, { id: sceneId }),
    await member.query(api.scenes.getById, { id: sceneId, playerId: "member-player" }),
    await t.query(api.scenes.getById, { id: sceneId, ...guestProof }),
    await t.withIdentity({ subject: "other-account" }).query(api.scenes.getById, { id: sceneId, ...guestProof }),
  ]) {
    expect(view as unknown).toEqual(playerView(sceneId));
    expect(JSON.stringify(view)).not.toContain("secret");
  }
});

test("the scene creator receives the full document, also when listed as a player", async () => {
  const { t, owner, sceneId, guestProof } = await setup();
  const stored = await t.run((ctx) => ctx.db.get(sceneId));
  for (const proof of [{}, { playerId: "member-player" }, guestProof]) {
    expect(await owner.query(api.scenes.getById, { id: sceneId, ...proof }) as unknown).toEqual({ ...stored, isCreator: true });
  }
  await t.run((ctx) => ctx.db.patch(sceneId, {
    players: [{ id: "dm-player", clerkUserId: "secret-dm-account", playerName: "DM", characterName: "NPC", tokenInstanceIds: ["secret-token"] }],
  }));
  const listed = await owner.query(api.scenes.getById, { id: sceneId, playerId: "dm-player" });
  expect(listed?.tokens).toHaveLength(3);
  expect(listed?.players?.[0].tokenInstanceIds).toEqual(["secret-token"]);
});

test("guest access to the player view stays scoped to its own scene", async () => {
  const { t, sceneId, guestProof } = await setup();
  const otherScene = await t.run((ctx) => ctx.db.insert("scenes", {
    creatorId: "other-dm", name: "Other", mapUrl: "map", lights: [], mirrors: [], presets: [], updatedAt: 1,
    players: [{ id: "guest-player", playerName: "Guest", characterName: "Rogue", tokenInstanceIds: [] }],
  }));
  expect(await t.query(api.scenes.getById, { id: otherScene, ...guestProof })).toBeNull();
  expect(await t.query(api.scenes.getById, { id: sceneId })).toBeNull();
});

test("scenes saved before tokens, effects and players existed still load for players", async () => {
  const { t, member } = await setup();
  const legacy = await t.run((ctx) => ctx.db.insert("scenes", {
    creatorId: "dm", name: "Old", mapUrl: "map", lights: [], mirrors: [], presets: [], updatedAt: 1,
    players: [{ id: "p", clerkUserId: "secret-member-account", playerName: "Member", characterName: "Hero", tokenInstanceIds: ["gone"] }],
  }));
  expect(await member.query(api.scenes.getById, { id: legacy }) as unknown).toEqual({
    _id: legacy, isCreator: false, name: "Old", mapUrl: "map", updatedAt: 1, lights: [], mirrors: [], effects: [],
    presets: [], tokenTemplates: [], tokens: [],
    players: [{ id: "p", playerName: "Member", characterName: "Hero", tokenInstanceIds: [] }],
  });
});

test("revealing and hiding scene items updates the player view", async () => {
  const { owner, member, sceneId } = await setup();
  const save = async (hidden: boolean) => {
    const scene = await owner.query(api.scenes.getById, { id: sceneId });
    if (!scene?.isCreator) throw new Error("Expected the creator's document");
    await owner.mutation(api.scenes.update, {
      id: sceneId, creatorId: "secret-dm-account", effects: [],
      lights: scene.lights.map((light) => ({ ...light, hidden })),
      mirrors: scene.mirrors.map((mirror) => ({ ...mirror, hidden })),
      tokenTemplates: scene.tokenTemplates ?? [],
      tokens: (scene.tokens ?? []).map((token) => ({ ...token, hidden })),
    });
    return (await member.query(api.scenes.getById, { id: sceneId }))!;
  };
  const revealed = await save(false);
  expect(revealed.updatedAt).toBeGreaterThan(7);
  expect(revealed.lights).toHaveLength(4);
  expect(revealed.mirrors).toHaveLength(2);
  expect(revealed.tokens?.map((token) => token.id)).toEqual(["hero-token", "secret-token", "secret-assigned"]);
  expect(revealed.tokenTemplates?.map((template) => template.id)).toEqual(["hero", "secret-hidden"]);
  expect(revealed.players?.[0].tokenInstanceIds).toEqual(["hero-token", "secret-assigned"]);

  const hidden = await save(true);
  for (const items of [hidden.lights, hidden.mirrors, hidden.tokens, hidden.tokenTemplates]) expect(items).toEqual([]);
  expect(hidden.players?.map((player) => player.tokenInstanceIds)).toEqual([[], []]);
});

test("private effect versions resolve for players only while a visible instance pins them", async () => {
  const { t, owner, member, sceneId, guestProof } = await setup();
  const effectId = await t.run(async (ctx) => {
    const definition = EFFECT_STARTERS[0];
    const id = await ctx.db.insert("effects", {
      authorId: "secret-dm-account", name: definition.name, description: definition.description,
      kind: definition.kind, visibility: "private", latestVersion: 2, createdAt: 1, updatedAt: 1,
    });
    for (const version of [1, 2]) await ctx.db.insert("effectVersions", { ...definition, effectId: id, version, createdAt: 1 });
    return id;
  });
  const pin = (id: string, version: number, hidden: boolean): EffectInstance => ({ id, effectId, version, ...effectFields, hidden });
  const place = (effects: EffectInstance[]) => t.run((ctx) => ctx.db.patch(sceneId, { effects }));
  const args = { refs: [1, 2].map((version) => ({ effectId, version })), sceneId };
  const readable = async () => {
    const forMember = (await member.query(api.effects.getVersions, args)).map((row) => row.version);
    expect((await t.query(api.effects.getVersions, { ...args, ...guestProof })).map((row) => row.version)).toEqual(forMember);
    expect(await owner.query(api.effects.getVersions, args)).toHaveLength(2);
    return forMember;
  };

  await place([pin("a", 1, false), pin("b", 2, true)]);
  expect(await readable()).toEqual([1]);
  await place([pin("a", 1, true), pin("b", 2, false)]);
  expect(await readable()).toEqual([2]);
  await place([pin("a", 1, true), pin("c", 1, false)]);
  expect(await readable()).toEqual([1]);
  await place([pin("a", 1, true)]);
  expect(await readable()).toEqual([]);
});

test("only the creator's document identifies an account to save the scene as", async () => {
  const { owner, member, sceneId } = await setup();
  expect(getSceneCreatorId((await owner.query(api.scenes.getById, { id: sceneId }))!)).toBe("secret-dm-account");
  expect(getSceneCreatorId((await member.query(api.scenes.getById, { id: sceneId }))!)).toBeNull();
});

test("hover follows tokens that leave and stay in a synced scene", () => {
  const token = (id: string) => ({ id, templateId: "hero", x: 0, y: 0, size: 22, hidden: false });
  const store = useTokenStore.getState();
  store.loadSceneTokens([], [token("a"), token("b")]);
  store.setHoveredTokenId("a");
  store.applySyncedTokens([], [token("a")]);
  expect(useTokenStore.getState().hoveredTokenId).toBe("a");
  store.applySyncedTokens([], [token("b")]);
  expect(useTokenStore.getState().hoveredTokenId).toBeNull();
  // Another scene or view starts without a hover, even when it holds the same token.
  store.setHoveredTokenId("b");
  store.loadSceneTokens([], [token("b")]);
  expect(useTokenStore.getState().hoveredTokenId).toBeNull();
  store.loadSceneTokens([], []);
});
