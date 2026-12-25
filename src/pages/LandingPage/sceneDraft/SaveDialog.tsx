import { useAuth } from "@clerk/react";
import { usePostHog } from "@posthog/react";
import { useConvexAuth, useMutation } from "convex/react";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { Link, useNavigate } from "react-router-dom";
import { api } from "../../../../convex/_generated/api";
import type { Id } from "../../../../convex/_generated/dataModel";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { ANALYTICS_EVENTS, errorCategory, setSceneEntrySource } from "@/lib/analytics";
import { analyticsOperationGuard } from "@/lib/analyticsOperation";
import { createId } from "@/lib/createId";
import { useAnalyticsView } from "@/lib/hooks/useAnalyticsView";
import { useDeleteUploadedFile, useMapUpload } from "@/utils/uploadthing";
import { describeDraft, restoreDraft, type SceneDraft } from "./draft";
import { forgetDraft } from "./storage";

// Match the creation limit in convex/lib/spamProtection.ts before uploading the map.
const MAX_SCENE_NAME_LENGTH = 200;

function MapThumbnail({ file }: { file: File }) {
  const preview = useRef<HTMLImageElement>(null);
  useEffect(() => {
    const url = URL.createObjectURL(file);
    preview.current!.src = url;
    return () => URL.revokeObjectURL(url);
  }, [file]);
  return <img ref={preview} alt="Map to upload" className="size-16 shrink-0 rounded-md bg-muted object-contain" />;
}

export default function SaveDialog({ draft, onClose }: { draft: SceneDraft | null; onClose: (restored?: SceneDraft) => void }) {
  const [scene] = useState(() => draft ? describeDraft(draft) : restoreDraft());
  const [file, setFile] = useState(scene?.file);
  const [name, setName] = useState(() => scene?.name.replace(/\.[^.]+$/, "").slice(0, MAX_SCENE_NAME_LENGTH) ?? "");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const submitting = useRef(false);
  const [created, setCreated] = useState<Id<"scenes"> | null>(null);
  const { userId } = useAuth();
  const { isAuthenticated, isLoading } = useConvexAuth();
  const { startUpload, discardThumbnail, readyThumbnail } = useMapUpload();
  const remove = useDeleteUploadedFile();
  const create = useMutation(api.scenes.create);
  const update = useMutation(api.scenes.update);
  const navigate = useNavigate();
  const posthog = usePostHog();

  useAnalyticsView(ANALYTICS_EVENTS.CreateSceneDialogOpened, "landing-scene", {}, !!scene);

  const close = () => {
    if (submitting.current) return;
    forgetDraft();
    onClose(!draft && scene && file && !created ? { file, lights: scene.lights } : undefined);
  };

  // Only an explicit submit can upload a file. Never submit inside an effect
  // or in response to the authentication redirect itself.
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!scene || !file || !userId || !isAuthenticated || submitting.current || !name.trim()) return;
    // Two submit events can reach this handler before React disables the button.
    submitting.current = true;
    setBusy(true);
    setError("");
    const measurable = analyticsOperationGuard();
    const attempt_id = createId();
    let id = created;
    let key: string | undefined;
    try {
      if (!id) {
        posthog.capture(ANALYTICS_EVENTS.SceneCreateStarted, { attempt_id });
        const uploaded = (await startUpload(file))?.[0];
        if (!uploaded?.ufsUrl || !uploaded.key) throw new Error("Upload failed");
        key = uploaded.key;
        id = await create({
          creatorId: userId, name: name.trim(), mapUrl: uploaded.ufsUrl, thumbnailUrl: await readyThumbnail(2000),
        });
        setCreated(id);
        forgetDraft();
        if (measurable()) posthog.capture(ANALYTICS_EVENTS.SceneCreated, {
          has_map_upload: true, scene_id: id, role: "gm", attempt_id,
        });
      }
      await update({ id, creatorId: userId, lights: scene.lights, mirrors: scene.mirrors, tokenTemplates: [], tokens: [] });
    } catch (reason) {
      if (id) {
        setError("Your map is saved. Try applying the lights again or open the scene as it is.");
      } else if (key) {
        if (measurable()) posthog.capture(ANALYTICS_EVENTS.CreateSceneMutationFailed, {
          error_category: errorCategory(reason), attempt_id,
        });
        void remove(key).catch(() => {});
        discardThumbnail();
        setError("The scene couldn’t be created. Please try again.");
      } else {
        setError("Map upload failed. Check your connection and use a PNG, JPEG or WebP up to 4 MB.");
      }
      submitting.current = false;
      setBusy(false);
      return;
    }
    // Session storage can be disabled even for an already signed-in visitor.
    try { setSceneEntrySource("create"); } catch { /* Analytics must not block navigation. */ }
    void navigate("/scene?id=" + encodeURIComponent(id), { replace: true });
  };

  return (
    <Dialog open onOpenChange={open => { if (!open) close(); }}>
      <DialogContent showCloseButton={!busy} className="max-h-[90dvh] overflow-y-auto overscroll-contain">
        <DialogHeader>
          <DialogTitle>{scene ? "Keep this encounter" : "This draft is no longer available"}</DialogTitle>
          <DialogDescription>
            {scene
              ? "Save your map and lights to your library, then keep editing at the table."
              : "Choose your map again on this page. Nothing has been uploaded."}
          </DialogDescription>
        </DialogHeader>
        {scene && (
          <form className="grid min-w-0 gap-4" onSubmit={submit}>
            <div data-analytics-block="" className="flex min-w-0 items-center gap-3">
              {file && <MapThumbnail file={file} />}
              <div className="min-w-0 text-sm">
                <p className="truncate font-medium">{scene.name}</p>
                <p className="text-muted-foreground">
                  {scene.lights.length} {scene.lights.length === 1 ? "light" : "lights"}
                  {scene.mirrors.length > 0 && <> · {scene.mirrors.length} {scene.mirrors.length === 1 ? "mirror" : "mirrors"}</>}
                </p>
              </div>
            </div>
            {!scene.file && (
              <label className="grid gap-2 text-sm">
                This tab kept your lighting. Choose the same image again to continue.
                <Input type="file" accept="image/png,image/jpeg,image/webp" disabled={busy || !!created}
                  onChange={event => {
                    const picked = event.target.files?.[0];
                    if (!picked) return;
                    const matches = picked.name === scene.name && picked.size === scene.size && picked.type === scene.type;
                    setFile(matches ? picked : null);
                    setError(matches ? "" : "Choose the original map to keep your lights aligned.");
                  }} />
              </label>
            )}
            <label className="grid gap-2 text-sm">Scene name
              <Input value={name} maxLength={MAX_SCENE_NAME_LENGTH} disabled={busy || !!created} onChange={event => setName(event.target.value)} required />
            </label>
            {!isAuthenticated && (
              <p role="status" className="text-sm">
                {isLoading ? "Connecting to your library…" : "Your library is unavailable. Check your connection or sign in again."}
              </p>
            )}
            {error && <p role="alert" className="text-sm">{error}</p>}
            <DialogFooter>
              {created && !busy ? (
                <Button variant="outline" asChild>
                  <Link to={"/scene?id=" + encodeURIComponent(created)}>Open scene</Link>
                </Button>
              ) : <Button variant="outline" type="button" onClick={close} disabled={busy}>Cancel</Button>}
              <Button type="submit" className="min-h-11 bg-[#ffb547] text-[#222017] hover:bg-[#ffc46d]" disabled={busy || !file || !name.trim() || !isAuthenticated}>
                {busy ? "Saving…" : created ? "Retry lighting" : "Upload and create scene"}
              </Button>
            </DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}
