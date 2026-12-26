import { expect, test } from "bun:test";
import { getFunctionName, type FunctionReference } from "convex/server";
import { api } from "../convex/_generated/api";
import * as effects from "../convex/effects";
import * as players from "../convex/players";
import * as scenes from "../convex/scenes";
import { pageUrl, parseJob, parseMinutes, parseShots } from "../scripts/preview/jobs.mjs";
import { ConvexReactClient } from "../scripts/preview/stubs/convexReact";

test("a page argument becomes a route, size and theme", () => {
  expect(parseJob("library@390x844@light")).toEqual({ route: "/library", viewport: { width: 390, height: 844 }, theme: "light", name: "library-390x844-light" });
  expect(parseJob("scene")).toEqual({ route: "/scene?id=preview", viewport: { width: 1440, height: 900 }, theme: "dark", name: "scene" });
  for (const home of ["home", "/", ""]) expect(parseJob(home)).toMatchObject({ route: "/", name: "home" });
  expect(parseJob("/scene").route).toBe("/scene?id=preview");
  expect(parseJob("constructor").route).toBe("/constructor");
  for (const wrong of ["scene@0x0", "scene@wide", "scene@390"]) expect(() => parseJob(wrong), wrong).toThrow("expected @WIDTHxHEIGHT");
});

test("two pages never share a screenshot file", () => {
  expect(parseShots(["scene", "scene", "library"]).map((job) => job.name)).toEqual(["scene", "library"]);
  expect(() => parseShots(["effects/new", "effects-new"])).toThrow("effects-new.png");
});

test("addresses join with one slash, and unusable durations are refused", () => {
  for (const base of ["http://localhost:5173", "http://localhost:5173/"]) expect(pageUrl(base, "/scene")).toBe("http://localhost:5173/scene");
  expect([undefined, "5", "0.5"].map((value) => parseMinutes(value))).toEqual([30, 5, 0.5]);
  for (const wrong of ["--help", "0", "-1", "35792", "Infinity"]) expect(parseMinutes(wrong), wrong).toBeNull();
});

type Shape = { type: string; value?: unknown; fieldType?: Shape; optional?: boolean };
/** Paths where `value` differs from a Convex validator's JSON. */
function mismatches(shape: Shape, value: unknown, path: string): string[] {
  switch (shape.type) {
    case "any": return [];
    case "union": return (shape.value as Shape[]).some((option) => mismatches(option, value, path).length === 0) ? []
      : (shape.value as Shape[]).map((option) => mismatches(option, value, path)).sort((a, b) => a.length - b.length)[0];
    case "array": return Array.isArray(value) ? value.flatMap((item, i) => mismatches(shape.value as Shape, item, `${path}[${i}]`)) : [path];
    case "object": {
      if (typeof value !== "object" || value === null || Array.isArray(value)) return [path];
      const fields = shape.value as Record<string, Required<Shape>>;
      const row = value as Record<string, unknown>;
      return [
        ...Object.keys(row).filter((key) => !(key in fields) && row[key] !== undefined).map((key) => `${path}.${key} (unknown)`),
        ...Object.entries(fields).flatMap(([key, field]) => row[key] === undefined ? (field.optional ? [] : [`${path}.${key} (missing)`]) : mismatches(field.fieldType, row[key], `${path}.${key}`)),
      ];
    }
    case "record": return typeof value === "object" && value !== null ? [] : [path];
    case "literal": return value === shape.value ? [] : [path];
    case "null": return value === null ? [] : [path];
    case "id": return typeof value === "string" ? [] : [path];
    default: return typeof value === shape.type ? [] : [path];
  }
}

test("sample data has the shape the real queries declare", async () => {
  const client = new ConvexReactClient();
  const known = { effectId: "effect-0", version: 1 };
  const samples: Array<[query: unknown, reference: FunctionReference<"query">, args: Record<string, unknown>]> = [
    [scenes.getById, api.scenes.getById, { id: "preview" }],
    [scenes.getPresets, api.scenes.getPresets, { id: "preview" }],
    [scenes.getByCreatorId, api.scenes.getByCreatorId, { creatorId: "preview-user" }],
    [scenes.getSummariesByCreatorId, api.scenes.getSummariesByCreatorId, { creatorId: "preview-user" }],
    [players.getDmLastSeen, api.players.getDmLastSeen, { sceneId: "preview" }],
    [players.getSceneByInviteCode, api.players.getSceneByInviteCode, { inviteCode: "previewinvite" }],
    [players.getPlayerBookmarks, api.players.getPlayerBookmarks, { clerkUserId: "preview-user" }],
    [effects.getEffect, api.effects.getEffect, { effectId: "effect-0" }],
    [effects.getVersion, api.effects.getVersion, known],
    [effects.getVersions, api.effects.getVersions, { refs: [known, { effectId: "unknown", version: 1 }] }],
    [effects.listVersions, api.effects.listVersions, { effectId: "effect-0" }],
    [effects.listMine, api.effects.listMine, {}],
  ];
  const problems: string[] = [];
  for (const [query, reference, args] of samples) {
    const name = getFunctionName(reference);
    const sample = await client.query(reference, args);
    expect(sample, name).not.toBeNull();
    const shape = JSON.parse((query as { exportReturns(): string }).exportReturns()) as Shape | null;
    if (shape) problems.push(...mismatches(shape, sample, name));
  }
  expect(problems).toEqual([]);
  expect(await client.query(api.effects.getVersions, { refs: [{ effectId: "unknown", version: 1 }] })).toEqual([]);
  expect(await client.query(api.players.getSceneByInviteCode, { inviteCode: "wrong" })).toBeNull();
});
