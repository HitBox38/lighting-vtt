import { ConvexError, v } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import { query, mutation, type MutationCtx, type QueryCtx } from "./_generated/server";
import { getCurrentUserId } from "./lib/auth";
import { isValidTokenPosition, withTokenMoves } from "../shared/index";
import { assertCreatorMatchesIdentity, getCurrentUserIdOrNull } from "./lib/auth";
import { canAuthenticatePlayer, hashGuestPlayerToken, hasGuestPlayerSession } from "./lib/playerAuth";
import { canReadScene } from "./lib/sceneAuth";
import { findTokenMoves, saveTokenMoves } from "./lib/tokenMoves";
import { GUEST_REJOIN_MS, isGuestPlayerToken } from "../shared/playerSession";
import { assertSceneSize, limitSceneActivity, limitSceneWrite, MAX_PLAYER_NAME_LENGTH, MAX_SCENE_PLAYERS } from "./lib/spamProtection";

const DM_ONLINE_THRESHOLD_MS = 45_000;

/** Convex mutations are serializable, so concurrent first heartbeats still create one row. */
async function findDmPresence(ctx: QueryCtx, sceneId: Id<"scenes">) {
  return await ctx.db.query("dmPresence")
    .withIndex("by_sceneId", (q) => q.eq("sceneId", sceneId))
    .first();
}

async function findPlayerAccount(ctx: QueryCtx, sceneId: Id<"scenes">, clerkUserId: string) {
  return await ctx.db.query("scenePlayerAccounts")
    .withIndex("by_sceneId_and_clerkUserId", (q) => q.eq("sceneId", sceneId).eq("clerkUserId", clerkUserId))
    .unique();
}

/** Call only for accounts on the scene's roster. */
async function addPlayerAccount(ctx: MutationCtx, sceneId: Id<"scenes">, clerkUserId: string) {
  if (!await findPlayerAccount(ctx, sceneId, clerkUserId)) {
    await ctx.db.insert("scenePlayerAccounts", { sceneId, clerkUserId });
  }
}

/** Scenes not opened since presence moved to its own table only have `dmLastSeen`. */
async function isDmOnline(ctx: QueryCtx, scene: Doc<"scenes">): Promise<boolean> {
  const lastSeen = (await findDmPresence(ctx, scene._id))?.lastSeen ?? scene.dmLastSeen;
  return typeof lastSeen === "number" && Date.now() - lastSeen < DM_ONLINE_THRESHOLD_MS;
}

function generateInviteCode(): string {
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz23456789";
  let code = "";
  for (let i = 0; i < 8; i++) {
    code += chars[Math.floor(Math.random() * chars.length)];
  }
  return code;
}

/** Generate (or regenerate) an invite code for a scene. */
export const createInviteCode = mutation({
  args: {
    sceneId: v.id("scenes"),
    creatorId: v.string(),
  },
  returns: v.string(),
  handler: async (ctx, args) => {
    await assertCreatorMatchesIdentity(ctx, args.creatorId);
    const scene = await ctx.db.get(args.sceneId);
    if (!scene) throw new Error("Scene not found");
    if (scene.creatorId !== args.creatorId) {
      throw new Error("Unauthorized: only the scene creator can generate invite codes");
    }

    if (scene.inviteCode) {
      return scene.inviteCode;
    }
    await limitSceneActivity(ctx, "sceneEdit", args.creatorId);

    const code = generateInviteCode();
    await ctx.db.patch(args.sceneId, { inviteCode: code });
    return code;
  },
});

/** Regenerate an invite code, invalidating the old one. */
export const regenerateInviteCode = mutation({
  args: {
    sceneId: v.id("scenes"),
    creatorId: v.string(),
  },
  returns: v.string(),
  handler: async (ctx, args) => {
    await assertCreatorMatchesIdentity(ctx, args.creatorId);
    const scene = await ctx.db.get(args.sceneId);
    if (!scene) throw new Error("Scene not found");
    if (scene.creatorId !== args.creatorId) {
      throw new Error("Unauthorized: only the scene creator can generate invite codes");
    }
    await limitSceneActivity(ctx, "sceneEdit", args.creatorId);

    const code = generateInviteCode();
    await ctx.db.patch(args.sceneId, { inviteCode: code });
    return code;
  },
});

/** Turn invites off. Seated players stay; new joins need a newly created code. */
export const disableInvites = mutation({
  args: {
    sceneId: v.id("scenes"),
    creatorId: v.string(),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    await assertCreatorMatchesIdentity(ctx, args.creatorId);
    const scene = await ctx.db.get(args.sceneId);
    if (!scene) throw new Error("Scene not found");
    if (scene.creatorId !== args.creatorId) {
      throw new Error("Unauthorized: only the scene creator can turn off invites");
    }

    if (scene.inviteCode === undefined) return null;
    await ctx.db.patch(args.sceneId, { inviteCode: undefined });
    return null;
  },
});

/** Look up a scene by its invite code. Returns null if not found. */
export const getSceneByInviteCode = query({
  args: { inviteCode: v.string() },
  returns: v.union(
    v.object({
      _id: v.id("scenes"),
      name: v.string(),
      dmOnline: v.boolean(),
      alreadyJoined: v.boolean(),
    }),
    v.null(),
  ),
  handler: async (ctx, args) => {
    const scene = await ctx.db
      .query("scenes")
      .withIndex("by_inviteCode", (q) => q.eq("inviteCode", args.inviteCode))
      .unique();

    if (!scene) return null;
    const userId = await getCurrentUserIdOrNull(ctx);

    const dmOnline = await isDmOnline(ctx, scene);

    return {
      _id: scene._id,
      name: scene.name,
      dmOnline,
      alreadyJoined: userId !== null && (scene.players ?? []).some((player) => player.clerkUserId === userId),
    };
  },
});

/** DM heartbeat: marks the DM as online for this scene. */
export const dmHeartbeat = mutation({
  args: {
    sceneId: v.id("scenes"),
    creatorId: v.string(),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    await assertCreatorMatchesIdentity(ctx, args.creatorId);
    // Scenes never change owner, so an existing row is enough to authorize.
    const presence = await findDmPresence(ctx, args.sceneId);
    const scene = presence ? null : await ctx.db.get(args.sceneId);
    const owned = presence ?? scene;
    if (!owned) throw new Error("Scene not found");
    if (owned.creatorId !== args.creatorId) {
      throw new Error("Unauthorized");
    }
    await limitSceneActivity(ctx, "dmHeartbeat", args.creatorId);
    if (presence) {
      await ctx.db.patch(presence._id, { lastSeen: Date.now() });
    } else {
      await ctx.db.insert("dmPresence", { sceneId: args.sceneId, creatorId: args.creatorId, lastSeen: Date.now() });
      // Accounts that joined before `scenePlayerAccounts` existed. Later joins add their own row.
      for (const { clerkUserId } of scene?.players ?? []) {
        if (clerkUserId !== undefined) await addPlayerAccount(ctx, args.sceneId, clerkUserId);
      }
    }
    return null;
  },
});

/** Whether the caller is the creator or a current player, without reading the scene. Accounts that joined long ago can be missing. */
async function isKnownAtTable(ctx: QueryCtx, row: { sceneId: Id<"scenes">; creatorId: string }, proof: { playerId?: string; guestToken?: string }) {
  const userId = await getCurrentUserIdOrNull(ctx);
  return row.creatorId === userId ||
    (userId !== null && await findPlayerAccount(ctx, row.sceneId, userId) !== null) ||
    (proof.playerId !== undefined && await hasGuestPlayerSession(ctx, row.sceneId, proof.playerId, proof.guestToken));
}

/** When the DM was last seen, for the scene's creator and current players. Null when unknown or not allowed. */
export const getDmLastSeen = query({
  args: { sceneId: v.id("scenes"), playerId: v.optional(v.string()), guestToken: v.optional(v.string()) },
  returns: v.union(v.number(), v.null()),
  handler: async (ctx, args) => {
    const presence = await findDmPresence(ctx, args.sceneId);
    // Nobody at the table rereads the scene on every heartbeat.
    if (presence && await isKnownAtTable(ctx, presence, args)) return presence.lastSeen;
    const scene = await ctx.db.get(args.sceneId);
    if (!scene || !await canReadScene(ctx, scene, args)) return null;
    return presence?.lastSeen ?? scene.dmLastSeen ?? null;
  },
});

/** Token moves that are not in the scene yet, for its creator and current players. Null when there are none or not allowed. */
export const getTokenMoves = query({
  args: { sceneId: v.id("scenes"), playerId: v.optional(v.string()), guestToken: v.optional(v.string()) },
  returns: v.union(
    v.object({ updatedAt: v.number(), moved: v.array(v.object({ id: v.string(), x: v.number(), y: v.number(), from: v.object({ x: v.number(), y: v.number() }) })) }),
    v.null(),
  ),
  handler: async (ctx, args) => {
    const row = await findTokenMoves(ctx, args.sceneId);
    if (!row) return null;
    // Nobody at the table rereads the scene on every move.
    if (!await isKnownAtTable(ctx, row, args)) {
      const scene = await ctx.db.get(args.sceneId);
      if (!scene || !await canReadScene(ctx, scene, args)) return null;
    }
    const isCreator = row.creatorId === await getCurrentUserIdOrNull(ctx);
    return {
      updatedAt: row.updatedAt,
      moved: row.moved.filter((move) => isCreator || !move.hidden).map(({ id, x, y, from }) => ({ id, x, y, from })),
    };
  },
});

/** Transfer an existing guest seat. Never enroll on a failed resume or match by name. */
export const resumeGuestSeat = mutation({
  args: {
    sceneId: v.id("scenes"), inviteCode: v.string(), playerId: v.string(),
    rememberToken: v.string(), guestToken: v.string(),
  },
  returns: v.boolean(),
  handler: async (ctx, args) => {
    if (!isGuestPlayerToken(args.rememberToken) || !isGuestPlayerToken(args.guestToken)
      || args.rememberToken === args.guestToken || await getCurrentUserIdOrNull(ctx) !== null) return false;
    const scene = await ctx.db.get(args.sceneId);
    if (!scene?.inviteCode || scene.inviteCode !== args.inviteCode
      || !scene.players?.some((p) => p.id === args.playerId && p.clerkUserId === undefined)) return false;

    const session = await ctx.db.query("guestPlayerSessions")
      .withIndex("by_sceneId_and_playerId", (q) => q.eq("sceneId", scene._id).eq("playerId", args.playerId))
      .unique();
    if (!session?.rejoin || session.rejoin.expiresAt <= Date.now()
      || session.rejoin.hash !== await hashGuestPlayerToken(args.rememberToken)) return false;
    if (!await isDmOnline(ctx, scene)) throw new ConvexError("Wait for the DM to return and try again.");
    await limitSceneActivity(ctx, "resumeGuestSeat", session._id);
    // Only the active tab key rotates. Transfers never extend the original 12-hour window.
    await ctx.db.patch(session._id, { tokenHash: await hashGuestPlayerToken(args.guestToken) });
    return true;
  },
});

/** Player joins a scene. Returns the new player ID. */
export const joinScene = mutation({
  args: {
    sceneId: v.id("scenes"),
    inviteCode: v.optional(v.string()),
    playerName: v.string(),
    characterName: v.string(),
    // Retained for older clients; authenticated identity is authoritative.
    clerkUserId: v.optional(v.string()),
    guestToken: v.optional(v.string()),
    rememberToken: v.optional(v.string()),
  },
  returns: v.string(),
  handler: async (ctx, args) => {
    const clerkUserId = await getCurrentUserIdOrNull(ctx);
    if (args.clerkUserId !== undefined && args.clerkUserId !== clerkUserId) {
      throw new Error("Unauthorized: clerkUserId does not match the signed-in user");
    }
    const scene = await ctx.db.get(args.sceneId);
    if (!scene) throw new Error("Scene not found");

    if (!await isDmOnline(ctx, scene)) {
      throw new Error("Cannot join: the DM is not currently online");
    }

    const existingPlayers = scene.players ?? [];

    if (clerkUserId !== null) {
      const existing = existingPlayers.find(
        (p) => p.clerkUserId === clerkUserId,
      );
      if (existing) {
        return existing.id;
      }
    }

    // Resuming a current account member above is safe without an invite. Every
    // new enrollment, including guests and removed members, requires the invite.
    if (!scene.inviteCode || args.inviteCode !== scene.inviteCode) {
      throw new Error("Invalid scene invite");
    }
    if (clerkUserId === null && !isGuestPlayerToken(args.guestToken)) {
      throw new ConvexError("GUEST_SESSION_REQUIRED");
    }
    if (args.playerName.length > MAX_PLAYER_NAME_LENGTH || args.characterName.length > MAX_PLAYER_NAME_LENGTH) {
      throw new ConvexError(`Player and character names must be at most ${MAX_PLAYER_NAME_LENGTH} characters.`);
    }
    if (existingPlayers.length >= MAX_SCENE_PLAYERS) {
      throw new ConvexError("This scene is full. Ask the DM to remove unused players.");
    }
    // A shared scene budget prevents bypasses by rotating guest tokens/accounts.
    // Existing account members returned above, so reconnects consume no quota.
    await limitSceneWrite(ctx, "joinScene", scene._id);
    const playerId = crypto.randomUUID();

    const newPlayer = {
      id: playerId,
      playerName: args.playerName,
      characterName: args.characterName,
      ...(clerkUserId !== null ? { clerkUserId } : {}),
      tokenInstanceIds: [] as Array<string>,
    };

    await ctx.db.patch(args.sceneId, {
      players: [...existingPlayers, newPlayer],
    });

    if (clerkUserId === null && args.guestToken !== undefined) {
      await ctx.db.insert("guestPlayerSessions", {
        sceneId: args.sceneId,
        playerId,
        tokenHash: await hashGuestPlayerToken(args.guestToken),
        ...(isGuestPlayerToken(args.rememberToken) && args.rememberToken !== args.guestToken
          ? { rejoin: { hash: await hashGuestPlayerToken(args.rememberToken), expiresAt: Date.now() + GUEST_REJOIN_MS } }
          : {}),
      });
    }
    if (clerkUserId !== null) {
      await addPlayerAccount(ctx, args.sceneId, clerkUserId);
      const existingBookmark = await ctx.db
        .query("playerSceneBookmarks")
        .withIndex("by_clerkUserId_and_sceneId", (q) =>
          q.eq("clerkUserId", clerkUserId).eq("sceneId", args.sceneId),
        )
        .unique();

      if (!existingBookmark) {
        await ctx.db.insert("playerSceneBookmarks", {
          clerkUserId,
          sceneId: args.sceneId,
          playerId,
          playerName: args.playerName,
          characterName: args.characterName,
          savedAt: Date.now(),
        });
      } else {
        await ctx.db.patch(existingBookmark._id, {
          playerId,
          playerName: args.playerName,
          characterName: args.characterName,
          savedAt: Date.now(),
        });
      }
    }

    return playerId;
  },
});

/** DM updates a player's attributes (name, character, token assignments). */
export const updatePlayer = mutation({
  args: {
    sceneId: v.id("scenes"),
    creatorId: v.string(),
    playerId: v.string(),
    playerName: v.optional(v.string()),
    characterName: v.optional(v.string()),
    tokenInstanceIds: v.optional(v.array(v.string())),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    await assertCreatorMatchesIdentity(ctx, args.creatorId);
    const scene = await ctx.db.get(args.sceneId);
    if (!scene) throw new Error("Scene not found");
    if (scene.creatorId !== args.creatorId) {
      throw new Error("Unauthorized: only the scene creator can update players");
    }
    await limitSceneActivity(ctx, "sceneEdit", args.creatorId);

    const players = scene.players ?? [];
    const index = players.findIndex((p) => p.id === args.playerId);
    if (index === -1) throw new Error("Player not found");

    const tooLong = (next: string | undefined, current: string) =>
      next !== undefined && next !== current && next.length > MAX_PLAYER_NAME_LENGTH;
    if (tooLong(args.playerName, players[index].playerName) || tooLong(args.characterName, players[index].characterName)) {
      throw new ConvexError(`Player and character names must be at most ${MAX_PLAYER_NAME_LENGTH} characters.`);
    }

    const updated = { ...players[index] };
    if (args.playerName !== undefined) updated.playerName = args.playerName;
    if (args.characterName !== undefined) updated.characterName = args.characterName;
    if (args.tokenInstanceIds !== undefined) updated.tokenInstanceIds = args.tokenInstanceIds;

    const nextPlayers = [...players];
    nextPlayers[index] = updated;

    assertSceneSize(scene, { players: nextPlayers });
    await ctx.db.patch(args.sceneId, { players: nextPlayers });
    return null;
  },
});

/** DM removes a player from a scene, optionally replacing the invite code with it. */
export const removePlayer = mutation({
  args: {
    sceneId: v.id("scenes"),
    creatorId: v.string(),
    playerId: v.string(),
    resetInvite: v.optional(v.boolean()),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    await assertCreatorMatchesIdentity(ctx, args.creatorId);
    const scene = await ctx.db.get(args.sceneId);
    if (!scene) throw new Error("Scene not found");
    if (scene.creatorId !== args.creatorId) {
      throw new Error("Unauthorized: only the scene creator can remove players");
    }
    await limitSceneActivity(ctx, "sceneEdit", args.creatorId);

    const players = scene.players ?? [];
    const nextPlayers = players.filter((p) => p.id !== args.playerId);
    if (nextPlayers.length === players.length) {
      throw new ConvexError("That player was already removed.");
    }

    const activePlayerIds = (scene.activePlayerIds ?? []).filter(
      (id) => id !== args.playerId,
    );

    await ctx.db.patch(args.sceneId, {
      players: nextPlayers,
      activePlayerIds,
      // Invites that are off stay off.
      ...(args.resetInvite && scene.inviteCode ? { inviteCode: generateInviteCode() } : {}),
    });
    const session = await ctx.db.query("guestPlayerSessions")
      .withIndex("by_sceneId_and_playerId", (q) => q.eq("sceneId", args.sceneId).eq("playerId", args.playerId))
      .unique();
    if (session) await ctx.db.delete(session._id);
    const clerkUserId = players.find((p) => p.id === args.playerId)?.clerkUserId;
    const account = clerkUserId === undefined ? null : await findPlayerAccount(ctx, args.sceneId, clerkUserId);
    if (account) await ctx.db.delete(account._id);
    return null;
  },
});

/** DM toggles a player's turn (add/remove from activePlayerIds). */
export const setPlayerActive = mutation({
  args: {
    sceneId: v.id("scenes"),
    creatorId: v.string(),
    playerId: v.string(),
    active: v.boolean(),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    await assertCreatorMatchesIdentity(ctx, args.creatorId);
    const scene = await ctx.db.get(args.sceneId);
    if (!scene) throw new Error("Scene not found");
    if (scene.creatorId !== args.creatorId) {
      throw new Error("Unauthorized");
    }
    await limitSceneActivity(ctx, "sceneEdit", args.creatorId);
    if (args.active && !scene.players?.some((player) => player.id === args.playerId)) {
      throw new Error("Player not found");
    }

    const current = scene.activePlayerIds ?? [];
    let next: Array<string>;

    if (args.active) {
      next = current.includes(args.playerId)
        ? current
        : [...current, args.playerId];
    } else {
      next = current.filter((id) => id !== args.playerId);
    }

    await ctx.db.patch(args.sceneId, { activePlayerIds: next });
    return null;
  },
});

/** Remote player moves one of their assigned tokens. */
export const moveToken = mutation({
  args: {
    sceneId: v.id("scenes"),
    playerId: v.string(),
    guestToken: v.optional(v.string()),
    tokenId: v.string(),
    x: v.number(),
    y: v.number(),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    // v.number() also accepts NaN and infinities, which clients cannot draw.
    if (!isValidTokenPosition(args)) {
      throw new ConvexError("Invalid token position. Move the token closer to the map and try again.");
    }
    const scene = await ctx.db.get(args.sceneId);
    if (!scene) throw new Error("Scene not found");

    if (!await canAuthenticatePlayer(ctx, scene, args.playerId, args.guestToken)) {
      throw new ConvexError("PLAYER_AUTH_REQUIRED");
    }
    const players = scene.players ?? [];
    const player = players.find((p) => p.id === args.playerId);
    if (!player) throw new Error("Player not found in this scene");

    const activeIds = scene.activePlayerIds ?? [];
    if (!activeIds.includes(args.playerId)) {
      throw new Error("It is not your turn to move tokens");
    }

    // Players do not see hidden tokens, so those answer exactly like unassigned ones.
    const movable = scene.tokens?.find((token) => token.id === args.tokenId && !token.hidden);
    if (!movable || !player.tokenInstanceIds.includes(args.tokenId)) {
      throw new Error("You are not assigned to this token");
    }
    await limitSceneActivity(ctx, "playerMove", `${args.sceneId}:${args.playerId}`);
    await limitSceneActivity(ctx, "tableMoves", scene.creatorId);

    const row = await findTokenMoves(ctx, args.sceneId);
    const current = withTokenMoves(scene, row).tokens ?? [];
    const moving = (scene.tokens ?? []).indexOf(movable);
    const next = current.map((token, index) => index === moving ? { ...token, x: args.x, y: args.y } : token);
    await saveTokenMoves(ctx, scene, row, next, current[moving]);
    return null;
  },
});

const bookmarkFields = {
  _id: v.id("playerSceneBookmarks"),
  clerkUserId: v.string(),
  sceneId: v.id("scenes"),
  playerId: v.string(),
  playerName: v.string(),
  characterName: v.string(),
  savedAt: v.number(),
  sceneName: v.string(),
};

async function readOwnBookmarks(ctx: QueryCtx, clerkUserId: string) {
  const userId = await getCurrentUserId(ctx);
  if (clerkUserId !== userId) {
    throw new Error("Unauthorized: bookmarks belong to another account");
  }
  return await ctx.db
    .query("playerSceneBookmarks")
    .withIndex("by_clerkUserId", (q) => q.eq("clerkUserId", userId))
    .collect();
}

async function withScene(ctx: QueryCtx, bookmark: Doc<"playerSceneBookmarks">) {
  const scene = await ctx.db.get(bookmark.sceneId);
  if (!scene) return null;
  const { _id, clerkUserId, sceneId, playerId, playerName, characterName, savedAt } = bookmark;
  return { scene, row: { _id, clerkUserId, sceneId, playerId, playerName, characterName, savedAt, sceneName: scene.name } };
}

/** Scene bookmarks for a logged-in player. Presence is separate, so heartbeats do not reread every scene. */
export const listPlayerBookmarks = query({
  args: { clerkUserId: v.string() },
  returns: v.array(v.object(bookmarkFields)),
  handler: async (ctx, args) => {
    const rows = [];
    for (const bookmark of await readOwnBookmarks(ctx, args.clerkUserId)) {
      const found = await withScene(ctx, bookmark);
      if (found) rows.push(found.row);
    }
    return rows;
  },
});

/** When each bookmarked scene's DM was last seen. Left out: scenes nobody has open, and scenes the player was removed from. */
export const getBookmarkPresence = query({
  args: { clerkUserId: v.string() },
  // `onlineForMs` is judged by the server's clock, because a player's own can be wrong.
  // `lastSeen` makes every heartbeat a new result, so clients restart their countdown.
  returns: v.array(v.object({ sceneId: v.id("scenes"), lastSeen: v.number(), onlineForMs: v.number() })),
  handler: async (ctx, args) => {
    const rows = [];
    for (const sceneId of new Set((await readOwnBookmarks(ctx, args.clerkUserId)).map((bookmark) => bookmark.sceneId))) {
      // A bookmark outlives removal from the scene. The account row does not, and the first
      // heartbeat adds it for older players, so it exists whenever there is presence to report.
      if (!await findPlayerAccount(ctx, sceneId, args.clerkUserId)) continue;
      const presence = await findDmPresence(ctx, sceneId);
      if (presence) rows.push({ sceneId, lastSeen: presence.lastSeen, onlineForMs: Math.max(0, presence.lastSeen + DM_ONLINE_THRESHOLD_MS - Date.now()) });
    }
    return rows;
  },
});

/** For pages opened before `listPlayerBookmarks` existed. Rereads every scene on each DM heartbeat. */
export const getPlayerBookmarks = query({
  args: { clerkUserId: v.string() },
  returns: v.array(v.object({ ...bookmarkFields, dmOnline: v.boolean() })),
  handler: async (ctx, args) => {
    const rows = [];
    for (const bookmark of await readOwnBookmarks(ctx, args.clerkUserId)) {
      const found = await withScene(ctx, bookmark);
      if (found) rows.push({ ...found.row, dmOnline: await isDmOnline(ctx, found.scene) });
    }
    return rows;
  },
});

/** Remove a player scene bookmark. */
export const removeBookmark = mutation({
  args: { bookmarkId: v.id("playerSceneBookmarks") },
  returns: v.null(),
  handler: async (ctx, args) => {
    const userId = await getCurrentUserId(ctx);
    const bookmark = await ctx.db.get(args.bookmarkId);
    if (!bookmark) return null;
    if (bookmark.clerkUserId !== userId) {
      throw new Error("Unauthorized: bookmarks belong to another account");
    }
    await ctx.db.delete(args.bookmarkId);
    return null;
  },
});
