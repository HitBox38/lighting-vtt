import { ConvexError, v } from "convex/values";
import { internalMutation, internalQuery, type MutationCtx } from "./_generated/server";

const MAX_STORED_BYTES = 500 * 1024 * 1024;
// Upload URLs are valid for one hour; leave time for an upload that starts late.
export const RESERVATION_MS = 90 * 60 * 1000;

async function findUsage(ctx: MutationCtx, ownerId: string) {
  return await ctx.db.query("uploadUsage")
    .withIndex("by_ownerId", (q) => q.eq("ownerId", ownerId))
    .unique();
}

export async function reserveStorage(ctx: MutationCtx, ownerId: string, bytes: number): Promise<string | null> {
  const now = Date.now();
  const usage = await findUsage(ctx, ownerId);
  const reservations = (usage?.reservations ?? []).filter((entry) => entry.expiresAt > now);
  const committed = reservations.reduce((sum, entry) => sum + entry.bytes, usage?.usedBytes ?? 0);
  if (committed + bytes > MAX_STORED_BYTES) return null;
  const id = crypto.randomUUID();
  reservations.push({ id, bytes, expiresAt: now + RESERVATION_MS });
  if (usage) await ctx.db.patch(usage._id, { reservations });
  else await ctx.db.insert("uploadUsage", { ownerId, usedBytes: 0, reservations });
  return id;
}

/** Ends a reservation and counts what was really stored: 0 when the upload came to nothing. */
export async function settleStorage(ctx: MutationCtx, ownerId: string, reservationId: string | undefined, storedBytes: number) {
  const usage = await findUsage(ctx, ownerId);
  if (usage) {
    await ctx.db.patch(usage._id, {
      usedBytes: usage.usedBytes + storedBytes,
      reservations: usage.reservations.filter((entry) => entry.id !== reservationId),
    });
  } else if (storedBytes > 0) {
    await ctx.db.insert("uploadUsage", { ownerId, usedBytes: storedBytes, reservations: [] });
  }
}

/** Sets aside storage before an upload URL is issued. Returns null when the account is full. */
export const reserve = internalMutation({
  args: { ownerId: v.string(), bytes: v.number() },
  returns: v.union(v.string(), v.null()),
  handler: (ctx, args) => reserveStorage(ctx, args.ownerId, args.bytes),
});

/** Gives back a reservation for which no upload URL was issued. */
export const releaseReservation = internalMutation({
  args: { ownerId: v.string(), reservationId: v.string() },
  returns: v.null(),
  handler: async (ctx, args) => {
    await settleStorage(ctx, args.ownerId, args.reservationId, 0);
    return null;
  },
});

/** Ownership comes exclusively from signed completion callbacks, never scene data. */
export const isOwner = internalQuery({
  args: { key: v.string(), ownerId: v.string() },
  returns: v.boolean(),
  handler: async (ctx, args) => {
    const file = await ctx.db.query("uploadedFiles")
      .withIndex("by_key", (q) => q.eq("key", args.key))
      .unique();
    return file?.ownerId === args.ownerId;
  },
});

/** Called only after the UploadThing SDK verifies the provider's callback. */
export const recordCompleted = internalMutation({
  args: {
    key: v.string(), ownerId: v.string(), url: v.string(),
    // Absent for uploads that started before storage was counted.
    size: v.optional(v.number()), reservationId: v.optional(v.string()),
  },
  returns: v.null(),
  handler: async (ctx, { reservationId, ...args }) => {
    if (!args.ownerId.trim() || !args.key.trim()) {
      throw new ConvexError("Invalid upload ownership");
    }
    const existing = await ctx.db
      .query("uploadedFiles")
      .withIndex("by_key", (q) => q.eq("key", args.key))
      .unique();
    if (existing) {
      if (existing.ownerId !== args.ownerId) {
        throw new ConvexError("Upload ownership conflict");
      }
      return null;
    }
    await ctx.db.insert("uploadedFiles", args);
    await settleStorage(ctx, args.ownerId, reservationId, args.size ?? 0);
    return null;
  },
});

/** Called only after the provider confirmed the deletion. */
export const recordDeleted = internalMutation({
  args: { key: v.string() },
  returns: v.null(),
  handler: async (ctx, args) => {
    const file = await ctx.db.query("uploadedFiles")
      .withIndex("by_key", (q) => q.eq("key", args.key))
      .unique();
    if (!file || file.deletedAt !== undefined) return null;
    await ctx.db.patch(file._id, { deletedAt: Date.now() });
    const usage = await findUsage(ctx, file.ownerId);
    if (usage) await ctx.db.patch(usage._id, { usedBytes: Math.max(0, usage.usedBytes - (file.size ?? 0)) });
    return null;
  },
});
