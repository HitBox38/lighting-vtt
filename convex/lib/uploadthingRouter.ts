"use node";

import { createUploadthing, UploadThingError, type FileRouter } from "uploadthing/server";
import type { RateLimitReturns } from "@convex-dev/rate-limiter";

type CompletedUpload = { key: string; ownerId: string; url: string; size: number; reservationId?: string };

/** Identity is supplied by the HTTP action, never by request headers or input. */
export function createUploadRouter(
  ownerId: string | null,
  recordCompleted: (upload: CompletedUpload) => Promise<unknown>,
  checkUploadLimit: (ownerId: string, name: "uploadFile" | "uploadThumbnail") => Promise<RateLimitReturns>,
  reserveStorage: (ownerId: string, bytes: number) => Promise<string | null>,
) {
  const f = createUploadthing();
  const uploader = (maxFileSize: "16MB" | "512KB", maxBytes: number, limitName: "uploadFile" | "uploadThumbnail") =>
    f(
      { image: { maxFileSize, maxFileCount: 1 } },
      { awaitServerData: true },
    )
      .middleware(async ({ files }) => {
        if (!ownerId) {
          throw new UploadThingError({ code: "FORBIDDEN", message: "Sign in to upload files" });
        }
        // Only initiation runs middleware; signed completion callbacks must finish
        // even when the uploader has since exhausted their allowance.
        const limit = await checkUploadLimit(ownerId, limitName);
        if (!limit.ok) {
          throw new UploadThingError({
            code: "FORBIDDEN",
            message: `Too many uploads. Try again in ${Math.max(1, Math.ceil(limit.retryAfter / 1000))} seconds.`,
          });
        }
        // The SDK checks files after this hook; do not reserve for ones it will refuse.
        const size = files.length === 1 ? files[0].size : 0;
        if (!Number.isSafeInteger(size) || size <= 0 || size > maxBytes) {
          throw new UploadThingError({ code: "BAD_REQUEST", message: `Upload one image of at most ${maxFileSize.replace(/(?=[KM]B)/, " ")}` });
        }
        const reservationId = await reserveStorage(ownerId, size);
        if (reservationId === null) {
          throw new UploadThingError({
            code: "FORBIDDEN",
            message: "Your 500 MB image storage is full. Delete token images you no longer need, or ask us for help through Feedback.",
          });
        }
        return { ownerId, reservationId };
      })
      .onUploadComplete(async ({ file, metadata }) => {
        // The SDK authenticates this metadata using the callback signature.
        // Check its runtime shape as in-flight/legacy uploads may lack ownership.
        if (typeof metadata.ownerId !== "string" || !metadata.ownerId.trim()) {
          throw new UploadThingError({ code: "BAD_REQUEST", message: "Missing upload owner" });
        }
        await recordCompleted({
          key: file.key, ownerId: metadata.ownerId, url: file.ufsUrl, size: file.size,
          ...(typeof metadata.reservationId === "string" ? { reservationId: metadata.reservationId } : {}),
        });
        return { url: file.ufsUrl };
      });
  return {
    imageUploader: uploader("16MB", 16 * 1024 * 1024, "uploadFile"),
    thumbnailUploader: uploader("512KB", 512 * 1024, "uploadThumbnail"),
  } satisfies FileRouter;
}

export type UploadRouter = ReturnType<typeof createUploadRouter>;
