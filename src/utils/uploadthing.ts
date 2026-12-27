import {
  generateReactHelpers,
  generateUploadButton,
  generateUploadDropzone,
} from "@uploadthing/react";

import type { UploadRouter } from "../../convex/http";
import { useAuth } from "@clerk/react";
import { useMutation } from "convex/react";
import { api } from "../../convex/_generated/api";
import type { Id } from "../../convex/_generated/dataModel";
import { createElement, useRef, useState, type ComponentProps } from "react";
import { flushSync } from "react-dom";
import { usePostHog } from "@posthog/react";
import { ANALYTICS_EVENTS, errorCategory } from "@/lib/analytics";
import { getAnalyticsContext } from "@/lib/analyticsContext";
import { analyticsOperationGuard } from "@/lib/analyticsOperation";
import { authenticatedUploadHeaders } from "./uploadHeaders";
import { deleteUploadedFile } from "./deleteUploadedFile";
import { createThumbnail, prepareImageUploads } from "./compressImage";
import { forgetUploadedMap, rememberUploadedMap } from "./uploadedMap";

const CONVEX_URL = import.meta.env.VITE_CONVEX_SITE_URL as string;

const helpers = generateReactHelpers<UploadRouter>({
  url: `${CONVEX_URL}/api/uploadthing`,
});

/** Longest side of a token picture. */
const MAX_TOKEN_SIDE = 1024;

function useImageUploadPreparation(beforeUpload?: Parameters<typeof prepareImageUploads>[1], maxSide?: number) {
  const [isPreparing, setIsPreparing] = useState(false);
  const onBeforeUploadBegin = async (files: File[]) => {
    setIsPreparing(true);
    try {
      return await prepareImageUploads(files, beforeUpload, maxSide);
    } finally {
      setIsPreparing(false);
    }
  };
  return { isPreparing, onBeforeUploadBegin };
}

const FINISH_CANCELLED_MS = 10_000;

type UploadOperation = {
  attempt_id: string; started: number; original_bytes: number; uploaded_bytes: number; measurable: () => boolean; context: ReturnType<typeof getAnalyticsContext>;
  file?: File;
  allSent?: boolean;
  cancelled?: boolean;
  settled?: Promise<unknown>;
};

export function useUploadThing(
  endpoint: Parameters<typeof helpers.useUploadThing>[0],
  options?: Parameters<typeof helpers.useUploadThing>[1],
  purpose: "map" | "token" | "thumbnail" = "thumbnail",
) {
  const { getToken } = useAuth();
  const posthog = usePostHog();
  const deleteFile = useDeleteUploadedFile();
  const operation = useRef<UploadOperation | null>(null);
  /** The upload the user is waiting for: not yet in `operation` while a cancelled one is still stopping. */
  const latest = useRef<UploadOperation | null>(null);
  const stopping = useRef<Promise<unknown> | undefined>(undefined);
  const [isUploading, setIsUploading] = useState(false);
  const [controller, setController] = useState(() => new AbortController());
  const { onBeforeUploadBegin } = useImageUploadPreparation(
    options?.onBeforeUploadBegin,
    purpose === "token" ? MAX_TOKEN_SIDE : undefined,
  );
  const finish = (error?: unknown) => {
    const current = operation.current;
    if (!current) return;
    operation.current = null;
    if (!current.measurable()) return;
    posthog.capture(error ? ANALYTICS_EVENTS.AssetUploadFailed : ANALYTICS_EVENTS.AssetUploadCompleted, {
      ...current.context, attempt_id: current.attempt_id, purpose,
      duration_ms: Date.now() - current.started,
      original_bytes: current.original_bytes, uploaded_bytes: current.uploaded_bytes,
      compression_outcome: current.uploaded_bytes === 0 ? "preparation_failed" : current.uploaded_bytes < current.original_bytes ? "compressed" : "original",
      ...(error ? { error_category: current.cancelled ? "cancelled" : errorCategory(error) } : {}),
    });
  };
  const upload = helpers.useUploadThing(endpoint, {
    ...options,
    signal: controller.signal,
    onBeforeUploadBegin: async (files) => {
      const current = operation.current;
      const prepared = await onBeforeUploadBegin(files);
      if (current?.cancelled) throw new Error("Upload cancelled");
      if (current) {
        current.uploaded_bytes = prepared.reduce((n, f) => n + f.size, 0);
        current.file = prepared[0];
      }
      return prepared;
    },
    onUploadProgress: (percent) => {
      if (operation.current) operation.current.allSent = percent === 100;
      options?.onUploadProgress?.(percent);
    },
    onClientUploadComplete: (files) => {
      const current = operation.current;
      finish(current?.cancelled);
      if (current?.cancelled) {
        for (const { key } of files) deleteFile(key).catch((error) => console.error("Failed to delete upload", error));
        return;
      }
      if (purpose === "map" && current?.file && files[0]) rememberUploadedMap(files[0].ufsUrl, current.file);
      options?.onClientUploadComplete?.(files);
    },
    onUploadError: (error) => {
      const cancelled = operation.current?.cancelled;
      finish(error);
      if (!cancelled) options?.onUploadError?.(error);
    },
    headers: authenticatedUploadHeaders(getToken, options?.headers),
  });
  /** Stops the upload that is running. Its callbacks stay silent, and a new upload can start at once. */
  const cancelUpload = () => {
    const current = latest.current;
    if (!current) return;
    latest.current = null;
    current.cancelled = true;
    setIsUploading(false);
    if (!current.settled) return;
    stopping.current = current.settled.catch(() => {});
    // The server may already have the whole file. Only a finished upload tells its key, so give it time to finish and delete it then.
    if (current.allSent) setTimeout(() => controller.abort(), FINISH_CANCELLED_MS);
    else controller.abort();
    // The next upload can start in the same event, and must not get the aborted signal.
    flushSync(() => setController(new AbortController()));
  };
  return { ...upload, cancelUpload, startUpload: async (...args: Parameters<typeof upload.startUpload>) => {
    const current: UploadOperation = { attempt_id: crypto.randomUUID(), started: Date.now(), original_bytes: args[0].reduce((n, f) => n + f.size, 0), uploaded_bytes: 0, measurable: analyticsOperationGuard(), context: getAnalyticsContext() };
    latest.current = current;
    setIsUploading(true);
    // UploadThing's hook keeps the progress of all its uploads together, so never run two at once here.
    await stopping.current;
    if (current.cancelled) return undefined;
    operation.current = current;
    posthog.capture(ANALYTICS_EVENTS.AssetUploadStarted, { ...current.context, attempt_id: current.attempt_id, purpose, original_bytes: current.original_bytes });
    const settle = () => {
      if (latest.current !== current) return;
      latest.current = null;
      setIsUploading(false);
    };
    const settled = upload.startUpload(...args);
    current.settled = settled;
    let files: Awaited<typeof settled>;
    try { files = await settled; }
    catch (error) {
      finish(error);
      settle();
      if (current.cancelled) return undefined;
      throw error;
    }
    settle();
    return current.cancelled ? undefined : files;
  }, isUploading };
}

type UploadedThumbnail = { url: string; key: string };

/** Uploads a small picture of a map. Resolves to undefined on any failure: library cards then show the map itself. */
export async function uploadThumbnail(
  source: Parameters<typeof createThumbnail>[0],
  getToken: Parameters<typeof authenticatedUploadHeaders>[0],
  /** The map's own size, when `source` may be a shrunken copy. */
  size?: { width: number; height: number },
): Promise<UploadedThumbnail | undefined> {
  try {
    const thumbnail = await createThumbnail(source);
    if (!thumbnail) return undefined;
    const [uploaded] = await helpers.uploadFiles("thumbnailUploader", {
      files: [thumbnail.file], headers: authenticatedUploadHeaders(getToken),
    });
    // The map's size, so a scene can place this picture before its map has loaded. Browsers never send the part after "#".
    return { url: `${uploaded.ufsUrl}#${size?.width ?? thumbnail.mapWidth}x${size?.height ?? thumbnail.mapHeight}`, key: uploaded.key };
  } catch {
    return undefined;
  }
}

/** Uploads the files of `cutMapTiles` in one request. `onBegin` runs once the server has opened a tile set for them. */
export async function uploadMapTiles(
  sceneId: string,
  uploadId: string,
  size: { width: number; height: number },
  files: File[],
  getToken: Parameters<typeof authenticatedUploadHeaders>[0],
  onBegin: () => void,
) {
  await helpers.uploadFiles("mapTileUploader", {
    files, input: { sceneId, uploadId, width: size.width, height: size.height }, headers: authenticatedUploadHeaders(getToken), onUploadBegin: onBegin,
  });
}

/** Gives a scene its thumbnail once that has arrived. Never rejects; a thumbnail the scene cannot use is deleted. */
export function useStoreThumbnail() {
  const deleteFile = useDeleteUploadedFile();
  const setThumbnail = useMutation(api.scenes.setThumbnail);
  return async (id: Id<"scenes">, pending: Promise<UploadedThumbnail | undefined>) => {
    const file = await pending;
    if (!file) return;
    const stored = await setThumbnail({ id, thumbnailUrl: file.url }).catch(() => false);
    if (!stored) await deleteFile(file.key).catch(() => {});
  };
}

/** Uploads the map of a new scene together with a thumbnail, which never delays or fails the map or the scene. */
export function useMapUpload(options?: Pick<NonNullable<Parameters<typeof useUploadThing>[1]>, "onClientUploadComplete" | "onUploadError">) {
  const { getToken } = useAuth();
  const deleteFile = useDeleteUploadedFile();
  const storeThumbnail = useStoreThumbnail();
  const map = useRef<File | null>(null);
  const pending = useRef<Promise<UploadedThumbnail | undefined> | null>(null);

  /** Deletes the thumbnail, also when it is still on its way. Call wherever the map is deleted. */
  const discardThumbnail = () => {
    forgetUploadedMap();
    void pending.current?.then((file) => file && deleteFile(file.key)).catch(() => {});
    pending.current = null;
  };
  const { startUpload, isUploading, cancelUpload } = useUploadThing("imageUploader", {
    ...options,
    // Only for a map that the server accepted.
    onUploadBegin: () => { if (map.current) pending.current = uploadThumbnail(map.current, getToken); },
    onUploadError: (error) => { discardThumbnail(); return options?.onUploadError?.(error); },
  }, "map");

  return {
    isUploading,
    startUpload: (file: File) => {
      discardThumbnail();
      map.current = file;
      return startUpload([file]);
    },
    discardThumbnail,
    /** Stops a running upload and discards what it left. */
    cancelUpload: () => {
      cancelUpload();
      discardThumbnail();
    },
    /** Hands the thumbnail to the created scene without waiting for it. */
    attachThumbnail: (id: Id<"scenes">) => {
      if (pending.current) void storeThumbnail(id, pending.current);
      pending.current = null;
    },
  };
}

const BaseUploadButton = generateUploadButton<UploadRouter>({
  url: `${CONVEX_URL}/api/uploadthing`,
});

const BaseUploadDropzone = generateUploadDropzone<UploadRouter>({
  url: `${CONVEX_URL}/api/uploadthing`,
});

export function UploadButton(props: ComponentProps<typeof BaseUploadButton>) {
  const { getToken } = useAuth();
  const { isPreparing, onBeforeUploadBegin } = useImageUploadPreparation(props.onBeforeUploadBegin);
  return createElement(BaseUploadButton, {
    ...props,
    onBeforeUploadBegin,
    disabled: props.disabled || isPreparing,
    headers: authenticatedUploadHeaders(getToken, props.headers),
  });
}

export function UploadDropzone(props: ComponentProps<typeof BaseUploadDropzone>) {
  const { getToken } = useAuth();
  const { isPreparing, onBeforeUploadBegin } = useImageUploadPreparation(props.onBeforeUploadBegin);
  return createElement(BaseUploadDropzone, {
    ...props,
    onBeforeUploadBegin,
    disabled: props.disabled || isPreparing,
    headers: authenticatedUploadHeaders(getToken, props.headers),
  });
}

export function useDeleteUploadedFile() {
  const { getToken } = useAuth();
  return (key: string) => deleteUploadedFile(key, CONVEX_URL, getToken);
}
