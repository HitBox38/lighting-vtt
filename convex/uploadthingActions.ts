"use node";

import { v } from "convex/values";
import type { Id } from "./_generated/dataModel";
import { internalAction } from "./_generated/server";
import { internal } from "./_generated/api";
import {
  createRouteHandler,
  UTApi,
} from "uploadthing/server";
import { createUploadRouter } from "./lib/uploadthingRouter";
import { spamLimiter } from "./lib/spamProtection";
export type { UploadRouter } from "./lib/uploadthingRouter";

// ---------------------------------------------------------------------------
// Internal actions callable from HTTP actions in http.ts
// ---------------------------------------------------------------------------

/**
 * Proxy a request through the UploadThing route handler.
 *
 * We serialize the incoming Request into plain values, run the UT handler in
 * the Node.js runtime, and return the Response as plain values so http.ts can
 * reconstruct it.
 */
export const handleRequest = internalAction({
  args: {
    method: v.string(),
    url: v.string(),
    headersEntries: v.array(v.array(v.string())),
    body: v.union(v.string(), v.null()),
    ownerId: v.union(v.string(), v.null()),
  },
  returns: v.object({
    status: v.number(),
    headersEntries: v.array(v.array(v.string())),
    body: v.string(),
  }),
  handler: async (ctx, args): Promise<{
    status: number;
    headersEntries: string[][];
    body: string;
  }> => {
    let release = null as (() => Promise<unknown>) | null;
    const utHandler = createRouteHandler({
      router: createUploadRouter(args.ownerId,
        (upload) => ctx.runMutation(internal.uploads.recordCompleted, upload),
        (ownerId, name) => spamLimiter.limit(ctx, name, { key: ownerId }),
        async (ownerId, bytes) => {
          const reservationId = await ctx.runMutation(internal.uploads.reserve, { ownerId, bytes });
          if (reservationId !== null) {
            release = () => ctx.runMutation(internal.uploads.releaseReservation, { ownerId, reservationId });
          }
          return reservationId;
        },
        {
          begin: async (set) => {
            const begun = await ctx.runMutation(internal.mapTiles.begin, set);
            const { setId } = begun;
            if (setId) release = () => ctx.runMutation(internal.mapTiles.expire, { setId });
            return begun;
          },
          // The ID comes back from the metadata this app signed.
          recordFile: ({ setId, ...file }) => ctx.runMutation(internal.mapTiles.recordFile, { setId: setId as Id<"mapTiles">, ...file }),
        },
      ),
    });
    const reqHeaders = new Headers(
      args.headersEntries.map(([k, val]) => [k, val] as [string, string]),
    );

    const request = new Request(args.url, {
      method: args.method,
      headers: reqHeaders,
      body: args.method !== "GET" && args.method !== "HEAD" ? args.body : undefined,
    });

    let accepted = false;
    try {
      const response = await utHandler(request);
      const responseBody = await response.text();

      const responseHeaders: Array<Array<string>> = [];
      response.headers.forEach((value, key) => {
        responseHeaders.push([key, value]);
      });

      accepted = response.ok;
      return {
        status: response.status,
        headersEntries: responseHeaders,
        body: responseBody,
      };
    } finally {
      // The SDK checks file types and its own setup only after storage was reserved.
      // If giving it back fails, it expires by itself; the caller still gets the real response.
      if (!accepted) await release?.().catch((error) => console.error("Failed to release upload storage:", error));
    }
  },
});

const DELETE_RETRY_MS = 60 * 60_000;
const MAX_DELETE_ATTEMPTS = 24;

/** Deletes the files of a discarded tile set, and tries again hourly for a day while the provider refuses. */
export const deleteMapTiles = internalAction({
  args: { setId: v.id("mapTiles"), attempt: v.optional(v.number()) },
  returns: v.null(),
  handler: async (ctx, { setId, attempt = 1 }): Promise<null> => {
    try {
      const keys = await ctx.runQuery(internal.mapTiles.listDiscarded, { setId });
      if (keys.length > 0 && !(await new UTApi().deleteFiles(keys)).success) throw new Error("The provider did not delete the files");
      await ctx.runMutation(internal.mapTiles.forget, { setId, keys });
    } catch (error) {
      console.error("Failed to delete map tiles:", error);
      if (attempt < MAX_DELETE_ATTEMPTS) {
        await ctx.scheduler.runAfter(DELETE_RETRY_MS, internal.uploadthingActions.deleteMapTiles, { setId, attempt: attempt + 1 });
      }
    }
    return null;
  },
});

/** Deletes one tile that arrived when its set no longer took any. */
export const deleteMapTileFile = internalAction({
  args: { key: v.string(), attempt: v.optional(v.number()) },
  returns: v.null(),
  handler: async (ctx, { key, attempt = 1 }): Promise<null> => {
    try {
      if (!(await new UTApi().deleteFiles(key)).success) throw new Error("The provider did not delete the file");
    } catch (error) {
      console.error("Failed to delete a map tile:", error);
      if (attempt < MAX_DELETE_ATTEMPTS) {
        await ctx.scheduler.runAfter(DELETE_RETRY_MS, internal.uploadthingActions.deleteMapTileFile, { key, attempt: attempt + 1 });
      }
    }
    return null;
  },
});

/** Delete an uploaded file by its UploadThing key. */
export const deleteFile = internalAction({
  args: {
    key: v.string(),
    ownerId: v.union(v.string(), v.null()),
  },
  returns: v.object({
    success: v.boolean(),
    error: v.union(v.string(), v.null()),
    status: v.number(),
  }),
  handler: async (ctx, args): Promise<{ success: boolean; error: string | null; status: number }> => {
    // ownerId is supplied by the authenticated HTTP context, not its JSON body.
    if (!args.ownerId) return { success: false, error: "Sign in to delete files", status: 401 };
    if (!args.key.trim()) return { success: false, error: "Invalid key", status: 400 };
    if (!await ctx.runQuery(internal.uploads.isOwner, { key: args.key, ownerId: args.ownerId })) {
      // Legacy/untracked and other users' keys have the same response.
      return { success: false, error: "File not found", status: 404 };
    }
    const limit = await spamLimiter.limit(ctx, "deleteFile", { key: args.ownerId });
    if (!limit.ok) {
      return { success: false, error: `Too many file deletions. Try again in ${Math.max(1, Math.ceil(limit.retryAfter / 1000))} seconds.`, status: 429 };
    }
    try {
      const utapi = new UTApi();
      const result = await utapi.deleteFiles(args.key);
      if (!result.success) return { success: false, error: "Delete failed", status: 500 };
      await ctx.runMutation(internal.uploads.recordDeleted, { key: args.key });
      return { success: true, error: null, status: 200 };
    } catch (error) {
      console.error("Failed to delete file:", error);
      return { success: false, error: "Delete failed", status: 500 };
    }
  },
});
