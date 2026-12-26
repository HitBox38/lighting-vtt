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
import { usePostHog } from "@posthog/react";
import { ANALYTICS_EVENTS, errorCategory } from "@/lib/analytics";
import { getAnalyticsContext } from "@/lib/analyticsContext";
import { analyticsOperationGuard } from "@/lib/analyticsOperation";
import { authenticatedUploadHeaders } from "./uploadHeaders";
import { deleteUploadedFile } from "./deleteUploadedFile";
import { createThumbnail, prepareImageUploads } from "./compressImage";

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

export function useUploadThing(
  endpoint: Parameters<typeof helpers.useUploadThing>[0],
  options?: Parameters<typeof helpers.useUploadThing>[1],
  purpose: "map" | "token" | "thumbnail" = "thumbnail",
) {
  const { getToken } = useAuth();
  const posthog = usePostHog();
  const operation = useRef<{ attempt_id: string; started: number; original_bytes: number; uploaded_bytes: number; measurable: () => boolean; context: ReturnType<typeof getAnalyticsContext> } | null>(null);
  const { isPreparing, onBeforeUploadBegin } = useImageUploadPreparation(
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
      ...(error ? { error_category: errorCategory(error) } : {}),
    });
  };
  const upload = helpers.useUploadThing(endpoint, {
    ...options,
    onBeforeUploadBegin: async (files) => {
      const current = operation.current;
      try {
        const prepared = await onBeforeUploadBegin(files);
        if (current) current.uploaded_bytes = prepared.reduce((n, f) => n + f.size, 0);
        return prepared;
      } catch (error) { finish(error); throw error; }
    },
    onClientUploadComplete: (files) => { finish(); options?.onClientUploadComplete?.(files); },
    onUploadError: (error) => { finish(error); options?.onUploadError?.(error); },
    headers: authenticatedUploadHeaders(getToken, options?.headers),
  });
  return { ...upload, startUpload: async (...args: Parameters<typeof upload.startUpload>) => {
    operation.current = { attempt_id: crypto.randomUUID(), started: Date.now(), original_bytes: args[0].reduce((n, f) => n + f.size, 0), uploaded_bytes: 0, measurable: analyticsOperationGuard(), context: getAnalyticsContext() };
    posthog.capture(ANALYTICS_EVENTS.AssetUploadStarted, { ...operation.current.context, attempt_id: operation.current.attempt_id, purpose, original_bytes: operation.current.original_bytes });
    try { return await upload.startUpload(...args); }
    catch (error) { finish(error); throw error; }
  }, isUploading: isPreparing || upload.isUploading };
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
    void pending.current?.then((file) => file && deleteFile(file.key)).catch(() => {});
    pending.current = null;
  };
  const { startUpload, isUploading } = useUploadThing("imageUploader", {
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
