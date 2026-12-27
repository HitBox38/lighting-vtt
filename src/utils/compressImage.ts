import { decodeImage } from "@/utils/decodeImage";

const MIN_COMPRESSION_BYTES = 1024 * 1024;
// Most token art is a PNG far below 1 MB.
const MIN_PNG_COMPRESSION_BYTES = 32 * 1024;
const MAX_CANVAS_PIXELS = 32 * 1024 * 1024;

// APNG uses image/png too. Its animation control chunk must precede IDAT.
async function isStaticImage(file: File): Promise<boolean> {
  const signature = new Uint8Array(await file.slice(0, 8).arrayBuffer());
  if (file.type === "image/jpeg") {
    return signature[0] === 0xff && signature[1] === 0xd8 && signature[2] === 0xff;
  }
  if (![137, 80, 78, 71, 13, 10, 26, 10].every((byte, i) => signature[i] === byte)) {
    return false;
  }
  let offset = 8;
  while (offset + 12 <= file.size) {
    const header = new DataView(await file.slice(offset, offset + 8).arrayBuffer());
    const length = header.getUint32(0);
    const type = header.getUint32(4);
    if (offset + length + 12 > file.size) return false;
    if (type === 0x6163544c) return false; // acTL: animated PNG
    if (type === 0x49444154) return true; // IDAT: static image data
    if (type === 0x49454e44) return false; // IEND without image data
    offset += length + 12;
  }
  return false;
}

export async function drawToBlob(
  image: ImageBitmap, width: number, height: number, type: string, quality: number,
): Promise<Blob | null> {
  const canvas = document.createElement("canvas");
  try {
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext("2d");
    if (!context) return null;
    context.imageSmoothingQuality = "high";
    context.drawImage(image, 0, 0, width, height);
    const blob = await new Promise<Blob | null>((resolve) => { canvas.toBlob(resolve, type, quality); });
    // Browsers without an encoder for `type` can silently return PNG instead.
    return blob?.type === type ? blob : null;
  } finally {
    canvas.width = canvas.height = 0;
  }
}

/**
 * Best-effort upload optimization; retain the original unless we save at least 10%, or 75% below 1 MB.
 * An image longer than `maxSide` is also shrunk to it.
 */
export async function compressImage(file: File, maxSide = Infinity): Promise<File> {
  const isPng = file.type === "image/png";
  if (
    file.size < (isPng || maxSide < Infinity ? MIN_PNG_COMPRESSION_BYTES : MIN_COMPRESSION_BYTES) ||
    (!isPng && file.type !== "image/jpeg") ||
    typeof createImageBitmap !== "function" ||
    typeof document === "undefined"
  ) return file;

  let bitmap: ImageBitmap | undefined;
  try {
    if (!await isStaticImage(file)) return file;
    bitmap = await decodeImage(file);
    // Keep map coordinates and fine grid detail intact: never downscale without a `maxSide`.
    const scale = Math.min(1, maxSide / Math.max(bitmap.width, bitmap.height));
    const isShrunk = scale < 1;
    const width = Math.max(1, Math.round(bitmap.width * scale));
    const height = Math.max(1, Math.round(bitmap.height * scale));
    // Avoid allocating another large pixel buffer for unusually large maps.
    if (width * height > MAX_CANVAS_PIXELS) return file;
    const isSmall = file.size < MIN_COMPRESSION_BYTES;
    // Flat pictures pack this well as PNG. Encoding a large flat map only to discard the result takes seconds.
    const isFlat = isPng && isSmall && file.size < bitmap.width * bitmap.height / 4;
    if (!isShrunk && isSmall && (isFlat || !isPng)) return file;
    if (isShrunk) {
      // Firefox skips pixels when the canvas itself shrinks a picture this much.
      const small = await createImageBitmap(bitmap, { resizeWidth: width, resizeHeight: height, resizeQuality: "high" });
      bitmap.close();
      bitmap = small;
    }
    let blob = isShrunk && isFlat ? null : await drawToBlob(bitmap, width, height, "image/webp", 0.9);
    // Safari cannot encode WebP.
    if (isShrunk) blob ??= await drawToBlob(bitmap, width, height, file.type, 0.9);
    // Lossy WebP blurs pixel art, flat icons and small text. PNG packs those well, so they shrink less than painted art.
    if (!blob || blob.size > file.size * (isShrunk ? 1 : isSmall ? 0.25 : 0.9)) return file;
    return new File([blob], `${file.name.replace(/\.[^.]+$/, "")}.${blob.type.slice("image/".length)}`, {
      type: blob.type,
      lastModified: file.lastModified,
    });
  } catch {
    // Unsupported/corrupt images still go through the normal upload validation.
    return file;
  } finally {
    bitmap?.close();
  }
}

/** Longest side of a library card picture: a card is about 336 CSS pixels wide. */
const THUMBNAIL_SIZE = 640;

/** A small still picture of a map, with the map's own size. Throws or returns null when this browser cannot make one. */
export async function createThumbnail(
  source: Blob | ImageBitmap | HTMLImageElement,
): Promise<{ file: File; mapWidth: number; mapHeight: number } | null> {
  const map = source instanceof Blob ? await decodeImage(source) : source;
  let small: ImageBitmap | undefined;
  try {
    const scale = Math.min(1, THUMBNAIL_SIZE / Math.max(map.width, map.height));
    const width = Math.max(1, Math.round(map.width * scale));
    const height = Math.max(1, Math.round(map.height * scale));
    // Shrinking a large map on the canvas itself would freeze the page.
    small = await createImageBitmap(map, { resizeWidth: width, resizeHeight: height, resizeQuality: "high" });
    // Safari cannot encode WebP.
    const blob = await drawToBlob(small, width, height, "image/webp", 0.8)
      ?? await drawToBlob(small, width, height, "image/jpeg", 0.8);
    return blob && {
      file: new File([blob], `thumbnail.${blob.type.slice("image/".length)}`, { type: blob.type }),
      mapWidth: map.width,
      mapHeight: map.height,
    };
  } finally {
    small?.close();
    if (map !== source) (map as ImageBitmap).close();
  }
}

export async function prepareImageUploads(
  files: File[],
  beforeUpload?: (files: File[]) => Promise<File[]> | File[],
  maxSide?: number,
): Promise<File[]> {
  const selected = await beforeUpload?.(files) ?? files;
  const prepared: File[] = [];
  // Bound peak canvas memory when used by a multi-file upload component.
  for (const file of selected) prepared.push(await compressImage(file, maxSide));
  return prepared;
}
