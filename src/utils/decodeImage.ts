// Only a timing would show where a browser decodes, and taking one means decoding a large image first.
export const isFirefox = navigator.userAgent.includes("Firefox/");

/**
 * `createImageBitmap(blob)`, except that it does not freeze Firefox. Firefox decodes a blob on the
 * page's thread, even when a worker asks for it, but decodes an <img> in the background.
 */
export async function decodeImage(blob: Blob): Promise<ImageBitmap> {
  if (!isFirefox) return createImageBitmap(blob);
  const image = new Image();
  image.src = URL.createObjectURL(blob);
  try {
    await image.decode();
    return await createImageBitmap(image);
  } catch {
    // The slow way still has a chance, and reports the usual error of a broken image.
    return await createImageBitmap(blob);
  } finally {
    URL.revokeObjectURL(image.src);
    // Lets go of the image's own decoded copy.
    image.removeAttribute("src");
  }
}
