"use node";

import { createUploadthing, UploadThingError, type FileRouter } from "uploadthing/server";
import type { RateLimitReturns } from "@convex-dev/rate-limiter";
import { z } from "zod";
import { mapTileGrid, MAX_TILE_FILES } from "../../shared/mapTiles";

type CompletedUpload = { key: string; ownerId: string; url: string; size: number; reservationId?: string };
type UploadLimit = "uploadFile" | "uploadThumbnail" | "uploadMapTiles";

export interface MapTileUploads {
  begin: (set: { ownerId: string; sceneId: string; uploadId: string; width: number; height: number; fileCount: number; bytes: number }) =>
    Promise<{ setId?: string; refused?: string }>;
  recordFile: (file: { setId: string; index: number; key: string; url: string; size: number }) => Promise<unknown>;
}

/** Identity is supplied by the HTTP action, never by request headers or input. */
export function createUploadRouter(
  ownerId: string | null,
  recordCompleted: (upload: CompletedUpload) => Promise<unknown>,
  checkUploadLimit: (ownerId: string, name: UploadLimit) => Promise<RateLimitReturns>,
  reserveStorage: (ownerId: string, bytes: number) => Promise<string | null>,
  mapTiles: MapTileUploads,
) {
  const f = createUploadthing();
  // Only initiation runs middleware; signed completion callbacks must finish
  // even when the uploader has since exhausted their allowance.
  const requireAllowance = async (limitName: UploadLimit) => {
    if (!ownerId) {
      throw new UploadThingError({ code: "FORBIDDEN", message: "Sign in to upload files" });
    }
    const limit = await checkUploadLimit(ownerId, limitName);
    if (!limit.ok) {
      throw new UploadThingError({
        code: "FORBIDDEN",
        message: `Too many uploads. Try again in ${Math.max(1, Math.ceil(limit.retryAfter / 1000))} seconds.`,
      });
    }
    return ownerId;
  };
  const uploader = (maxFileSize: "16MB" | "512KB", maxBytes: number, limitName: "uploadFile" | "uploadThumbnail") =>
    f(
      { image: { maxFileSize, maxFileCount: 1 } },
      { awaitServerData: true },
    )
      .middleware(async ({ files }) => {
        const ownerId = await requireAllowance(limitName);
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
    /**
     * All files of one map in one request. File `n` of `mapTileGrid` is called `n.webp`. The browser does not
     * wait for the callback of each file, which takes longer than sending it; `mapTiles.finish` waits for them all.
     */
    mapTileUploader: f({ "image/webp": { maxFileSize: "4MB", maxFileCount: MAX_TILE_FILES } }, { awaitServerData: false })
      .input(z.object({ sceneId: z.string(), uploadId: z.string().max(64), width: z.number(), height: z.number() }))
      .middleware(async ({ files, input }) => {
        const ownerId = await requireAllowance("uploadMapTiles");
        const valid = files.length === mapTileGrid(input.width, input.height)?.fileCount
          && files.every(({ name, size }, index) => name === `${index}.webp` && Number.isSafeInteger(size) && size > 0);
        if (!valid) throw new UploadThingError({ code: "BAD_REQUEST", message: "These are not the tiles of a map" });
        const bytes = files.reduce((sum, { size }) => sum + size, 0);
        const { setId, refused } = await mapTiles.begin({ ownerId, ...input, fileCount: files.length, bytes });
        if (!setId) throw new UploadThingError({ code: "FORBIDDEN", message: refused ?? "This scene cannot get map tiles" });
        return { setId };
      })
      .onUploadComplete(async ({ file, metadata }) => {
        await mapTiles.recordFile({ setId: metadata.setId, index: Number.parseInt(file.name), key: file.key, url: file.ufsUrl, size: file.size });
      }),
  } satisfies FileRouter;
}

export type UploadRouter = ReturnType<typeof createUploadRouter>;
