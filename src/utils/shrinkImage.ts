const WORKER_CODE = `onmessage = async ({ data: { image, ...options } }) => {
  try {
    const small = await createImageBitmap(image, options);
    postMessage({ small }, [small]);
  } catch (error) {
    postMessage({ error });
  }
};`;

/** Shrinks in a worker, because browsers resize on the thread that asks. `image` cannot be used afterwards. */
export async function shrinkImage(image: ImageBitmap, scale: number): Promise<ImageBitmap> {
  const url = URL.createObjectURL(new Blob([WORKER_CODE], { type: "text/javascript" }));
  const worker = new Worker(url);
  try {
    return await new Promise((resolve, reject) => {
      worker.onmessage = ({ data }) => data.small ? resolve(data.small) : reject(data.error);
      worker.onerror = worker.onmessageerror = () => reject(new Error("The image could not be resized."));
      worker.postMessage({
        image,
        resizeWidth: Math.max(1, Math.round(image.width * scale)),
        resizeHeight: Math.max(1, Math.round(image.height * scale)),
        resizeQuality: "high",
      }, [image]);
    });
  } finally {
    worker.terminate();
    URL.revokeObjectURL(url);
  }
}
