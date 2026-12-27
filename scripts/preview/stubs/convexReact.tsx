/* eslint-disable react-refresh/only-export-components -- the preview server has hot reload off */
// Stands in for `convex/react` and `convex/react-clerk` in the preview server.
// Queries answer from the sample data below; mutations succeed and change nothing.
import type { ReactNode } from "react";
import { getFunctionName, type FunctionReference } from "convex/server";
import { EFFECT_STARTERS } from "@shared/effectStarters";

type Query = FunctionReference<"query">;
type Args = Record<string, unknown>;

const now = Date.now();
const effects = EFFECT_STARTERS.map((starter, index) => ({
  _id: `effect-${index}`, _creationTime: now, name: starter.name, description: starter.description, kind: starter.kind, category: starter.category,
  latestVersion: 1, publishedVersion: 1, authorId: "preview-user", visibility: "public", createdAt: now, updatedAt: now,
}));
const template = (id: string, name: string, borderColor: string) => ({ id, name, borderColor, imageKey: id, imageUrl: "/landing/temple-player-800.webp" });
const token = (id: string, templateId: string, x: number, y: number, initiative?: number) => ({ id, templateId, x, y, size: 40, hidden: false, initiative });
const scene = {
  _id: "preview", _creationTime: now, updatedAt: now, name: "Preview temple", mapUrl: "/landing/temple-dm-1600.webp",
  creatorId: "preview-user", inviteCode: "previewinvite",
  lights: [
    { id: "point", type: "radial", x: 400, y: 350, radius: 260, color: "#ffcc88", intensity: 1, locked: false, hidden: false },
    { id: "cone", type: "conic", x: 1000, y: 300, radius: 320, color: "#88aaff", intensity: 0.9, coneAngle: 60, targetX: 1200, targetY: 500, locked: false, hidden: false },
    { id: "line", type: "line", x: 600, y: 700, radius: 120, color: "#ffffff", intensity: 0.7, targetX: 900, targetY: 700, locked: false, hidden: false },
  ],
  mirrors: [{ id: "mirror", x1: 640, y1: 250, x2: 700, y2: 420, locked: false, fixedWidth: false, hidden: false }],
  effects: [{ id: "placed", effectId: "effect-0", version: 1, x: 760, y: 560, radius: 150, rotation: 0, params: {} }],
  presets: [],
  tokenTemplates: [template("goblin", "Goblin", "#4d7c0f"), template("hero", "Hero", "#1d4ed8")],
  tokens: [token("goblin-1", "goblin", 300, 520, 12), token("hero-1", "hero", 520, 450, 18)],
  players: [{ id: "player", playerName: "Sam", characterName: "Hero", tokenInstanceIds: ["hero-1"] }],
  activePlayerIds: ["player"],
};
const bookmark = { _id: "bookmark", clerkUserId: "preview-user", sceneId: scene._id, playerId: "player", sceneName: scene.name, playerName: "Sam", characterName: "Hero", savedAt: now };
const version = (effectId: unknown, number: unknown) => {
  const index = effects.findIndex((effect) => effect._id === effectId);
  return index < 0 ? null : { ...EFFECT_STARTERS[index], _id: `version-${index}`, _creationTime: now, createdAt: now, effectId, version: number };
};

const queries: Record<string, (args: Args) => unknown> = {
  "scenes:getById": () => ({ ...scene, isCreator: true }),
  "scenes:getPresets": () => scene.presets,
  "scenes:getByCreatorId": () => [scene],
  "scenes:getSummariesByCreatorId": () => {
    const { _id, _creationTime, name, mapUrl, updatedAt, lights, presets } = scene;
    return [{ _id, _creationTime, name, mapUrl, updatedAt, lightCount: lights.length, presetCount: presets.length }];
  },
  "players:getDmLastSeen": () => now,
  "players:getSceneByInviteCode": ({ inviteCode }) => inviteCode === scene.inviteCode ? { _id: scene._id, name: scene.name, dmOnline: true, alreadyJoined: false } : null,
  "players:getPlayerBookmarks": () => [{ ...bookmark, dmOnline: true }],
  // The library reads these two instead once #82 is merged.
  "players:listPlayerBookmarks": () => [bookmark],
  "players:getBookmarkPresence": () => [{ sceneId: scene._id, lastSeen: now, onlineForMs: 3_600_000 }],
  "effects:getEffect": ({ effectId }) => effects.find((effect) => effect._id === effectId) ?? null,
  "effects:getVersion": ({ effectId, version: number }) => version(effectId, number),
  "effects:getVersions": ({ refs }) => (refs as Array<{ effectId: string; version: number }>).map((ref) => version(ref.effectId, ref.version)).filter((row) => row !== null),
  "effects:listVersions": ({ effectId }) => effects.filter((effect) => effect._id === effectId).map(({ name }) => ({ version: 1, createdAt: now, name })),
  "effects:listMine": () => effects.slice(0, 1),
};
// Convex returns the same object until the data changes, and components rely on it.
const answers = new Map<string, unknown>();
function answer(query: Query, args: Args) {
  const name = getFunctionName(query);
  const key = name + JSON.stringify(args);
  if (!answers.has(key)) answers.set(key, queries[name]?.(args) ?? null);
  return answers.get(key);
}

const auth = { isLoading: false, isAuthenticated: true };
const succeed = async () => ({ ok: true, updatedAt: now });
const page = { results: effects, status: "Exhausted", loadMore() {} };
const emptyPage = { ...page, results: [], status: "LoadingFirstPage" };

export const useConvexAuth = () => auth;
export const useQuery = (query: Query, args: Args | "skip" = {}) => args === "skip" ? undefined : answer(query, args);
export const useQueries = (requests: Record<string, { query: Query; args: Args }>) =>
  Object.fromEntries(Object.entries(requests).map(([key, { query, args }]) => [key, answer(query, args)]));
export const usePaginatedQuery = (_query: Query, args: Args | "skip") => args === "skip" ? emptyPage : page;
export const useMutation = () => succeed;
export const useAction = useMutation;
export class ConvexReactClient {
  query = async (query: Query, args: Args = {}) => answer(query, args);
  mutation = succeed;
  action = succeed;
  setAuth() {}
  clearAuth() {}
}
export const ConvexProviderWithClerk = ({ children }: { children: ReactNode }) => <>{children}</>;
