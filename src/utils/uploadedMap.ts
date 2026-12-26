let uploaded: { url: string; file: File } | null = null;

/** Keeps the map this tab uploaded last, so that its new scene opens without downloading it. */
export function rememberUploadedMap(url: string, file: File) {
  uploaded = { url, file };
}

export function forgetUploadedMap() {
  uploaded = null;
}

/** Hands over the file once. A scene with another map lets it go too. */
export function takeUploadedMap(url: string): File | null {
  const file = uploaded?.url === url ? uploaded.file : null;
  uploaded = null;
  return file;
}
