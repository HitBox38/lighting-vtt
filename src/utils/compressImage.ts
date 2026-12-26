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
  let canvas: HTMLCanvasElement | undefined;
  try {
    if (!await isStaticImage(file)) return file;
    bitmap = await createImageBitmap(file);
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
    canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext("2d");
    if (!context) return file;
    context.drawImage(bitmap, 0, 0, width, height);
    const encode = (type: string) => new Promise<Blob | null>((resolve) => {
      canvas!.toBlob(resolve, type, 0.9);
    });
    let blob = isShrunk && isFlat ? null : await encode("image/webp");
    // Browsers without WebP encoding can silently return PNG instead, which is far too large for a photo.
    if (isShrunk && blob?.type !== "image/webp") blob = await encode(file.type);
    // Lossy WebP blurs pixel art, flat icons and small text. PNG packs those well, so they shrink less than painted art.
    const maxSize = file.size * (isShrunk ? 1 : isSmall ? 0.25 : 0.9);
    if (!blob || (!isShrunk && blob.type !== "image/webp") || blob.size > maxSize) return file;
    return new File([blob], `${file.name.replace(/\.[^.]+$/, "")}.${blob.type.slice("image/".length)}`, {
      type: blob.type,
      lastModified: file.lastModified,
    });
  } catch {
    // Unsupported/corrupt images still go through the normal upload validation.
    return file;
  } finally {
    bitmap?.close();
    if (canvas) canvas.width = canvas.height = 0;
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
