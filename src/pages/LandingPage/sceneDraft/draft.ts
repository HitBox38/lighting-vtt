import { z } from "zod";
import { radialLightSchema, conicLightSchema, mirrorSchema, type Mirror } from "@shared/index";
import { maxFileSize, maxLights, type MapLight } from "../components/mapLights";
import { draftKey } from "./storage";

/** World coordinates are pixels in the original image, independent of the demo's display size. */
export type SceneDraft = { file: File; lights: MapLight[]; mirrors?: Mirror[] };

const LIFETIME = 30 * 60 * 1000;
const savedDraft = z.object({
  savedAt: z.number(),
  name: z.string(),
  size: z.number().int().positive().max(maxFileSize),
  type: z.enum(["image/png", "image/jpeg", "image/webp"]),
  lights: z.array(z.discriminatedUnion("type", [radialLightSchema, conicLightSchema])).min(1).max(maxLights),
  mirrors: z.array(mirrorSchema),
  image: z.string().optional(),
});
type StoredDraft = z.infer<typeof savedDraft>;

export function describeDraft({ file, lights, mirrors = [] }: SceneDraft) {
  return { name: file.name, size: file.size, type: file.type, lights, mirrors, file };
}

// Only stage a file when the visitor chooses to continue through sign-in. If it
// won't fit, keep the lights and ask for the original file after the redirect.
export async function stageDraft(draft: SceneDraft) {
  const { file, ...info } = describeDraft(draft);
  const data: StoredDraft = savedDraft.parse({ ...info, savedAt: Date.now() });
  const metadata = JSON.stringify(data);
  sessionStorage.setItem(draftKey, metadata);
  try {
    const image = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result).split(",")[1]);
      reader.onerror = () => reject(reader.error);
      reader.readAsDataURL(file);
    });
    // A file removed while reading must never reappear on return.
    if (sessionStorage.getItem(draftKey) === metadata) {
      sessionStorage.setItem(draftKey, JSON.stringify({ ...data, image }));
    }
  } catch { /* The smaller, metadata-only entry is still valid. */ }
}

export function restoreDraft() {
  try {
    const { image, savedAt, ...info } = savedDraft.parse(JSON.parse(sessionStorage.getItem(draftKey) ?? "null"));
    if (Date.now() - savedAt > LIFETIME) return null;
    let file: File | null = null;
    if (image) {
      const decoded = atob(image);
      const bytes = new Uint8Array(decoded.length);
      for (let i = 0; i < bytes.length; i++) bytes[i] = decoded.charCodeAt(i);
      if (bytes.length === info.size) file = new File([bytes], info.name, { type: info.type });
    }
    return { ...info, file };
  } catch {
    return null;
  }
}
