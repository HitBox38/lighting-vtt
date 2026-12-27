import { analyticsOperationGuard } from "@/lib/analyticsOperation";
import { useState } from "react";
import { usePostHog } from "@posthog/react";
import { useForm } from "react-hook-form";
import { useNavigate } from "react-router-dom";
import { useMutation } from "convex/react";
import { api } from "../../../../convex/_generated/api";
import { useDeleteUploadedFile, useMapUpload } from "@/utils/uploadthing";
import { ANALYTICS_EVENTS, errorCategory, setSceneEntrySource } from "@/lib/analytics";
import { describeMutationError } from "@/lib/effects/errors";
import type { NewSceneFormData } from "../types";

/**
 * Encapsulates all state and handlers for the "Create New Scene" dialog:
 * form validation, image upload lifecycle (via useMapUpload), and Convex
 * mutation.
 *
 * Returns everything the `CreateSceneDialog` component needs to render and
 * everything the parent needs to open/close the dialog.
 *
 * NOTE: The hidden file `<input>` ref lives in the component, not here,
 * because React Compiler flags ref access on hook return objects.
 */
export function useCreateSceneForm(userId: string | undefined) {
  const deleteUploadedFile = useDeleteUploadedFile();
  const navigate = useNavigate();
  const posthog = usePostHog();

  // ---- Dialog open state ----------------------------------------------------
  const [isDialogOpen, setIsDialogOpen] = useState(false);

  // ---- Uploaded file tracking (for cleanup on cancel) -----------------------
  const [uploadedFile, setUploadedFile] = useState<{
    url: string;
    key: string;
  } | null>(null);

  // ---- The picked file itself, shown from the pick on ------------------------
  const [pickedFile, setPickedFile] = useState<File | null>(null);

  // ---- React Hook Form ------------------------------------------------------
  const {
    register,
    handleSubmit,
    setValue,
    reset,
    formState: { errors, isSubmitting },
    setError,
    clearErrors,
  } = useForm<NewSceneFormData>({
    defaultValues: { name: "", imageUrl: "" },
  });

  // ---- Convex mutation ------------------------------------------------------
  const createScene = useMutation(api.scenes.create);

  // ---- UploadThing hook -----------------------------------------------------
  const { startUpload, isUploading, cancelUpload, attachThumbnail } = useMapUpload({
    onClientUploadComplete: (res) => {
      const file = res?.[0];
      if (file?.ufsUrl && file?.key) {
        setValue("imageUrl", file.ufsUrl, { shouldValidate: true });
        setUploadedFile({ url: file.ufsUrl, key: file.key });
        clearErrors("imageUrl");
      }
    },
    onUploadError: (error) => {
      setPickedFile(null);
      setError("imageUrl", {
        message: `Upload failed: ${error.message}`,
      });
    },
  });

  // ---- Helpers --------------------------------------------------------------

  /** Stop the running upload, or delete the currently-uploaded file from UploadThing, if any. */
  const deleteCurrentUpload = async () => {
    cancelUpload();
    setPickedFile(null);
    if (!uploadedFile?.key) {
      setUploadedFile(null);
      return;
    }
    const keyToDelete = uploadedFile.key;
    setUploadedFile(null);
    try {
      await deleteUploadedFile(keyToDelete);
    } catch (error) {
      console.error("Failed to delete upload", error);
    }
  };

  // ---- Public handlers ------------------------------------------------------

  /** Called when the user picks a file from the native dialog. */
  const handleFileInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    // Reset the input so the same file can be re-selected if removed
    e.target.value = "";

    void deleteCurrentUpload();
    setValue("imageUrl", "");
    clearErrors("imageUrl");
    setPickedFile(file);
    void startUpload(file);
  };

  const handleDialogOpenChange = (open: boolean) => {
    setIsDialogOpen(open);
    if (open) {
      posthog.capture(ANALYTICS_EVENTS.CreateSceneDialogOpened);
    }
    if (!open) {
      void deleteCurrentUpload();
      reset();
    }
  };

  const onSubmit = async (data: NewSceneFormData) => {
    if (!userId) {
      setError("root", {
        message: "You must be signed in to create a scene",
      });
      return;
    }

    const measurable = analyticsOperationGuard();
    const attempt_id = crypto.randomUUID();
    posthog.capture(ANALYTICS_EVENTS.SceneCreateStarted, { attempt_id });
    try {
      const newId = await createScene({
        creatorId: userId,
        name: data.name.trim(),
        mapUrl: data.imageUrl,
      });
      attachThumbnail(newId);

      if (measurable()) posthog.capture(ANALYTICS_EVENTS.SceneCreated, { has_map_upload: Boolean(data.imageUrl), scene_id: newId, role: "gm", attempt_id });
      setSceneEntrySource("create");
      setIsDialogOpen(false);
      reset();
      setUploadedFile(null);
      setPickedFile(null);
      navigate(`/scene?id=${encodeURIComponent(newId)}`);
    } catch (error) {
      if (measurable()) posthog.capture(ANALYTICS_EVENTS.CreateSceneMutationFailed, {
        error_category: errorCategory(error), attempt_id,
      });
      setError("root", {
        message: describeMutationError(error, "Could not create the scene"),
      });
    }
  };

  const handleRemoveImage = async () => {
    // Before the delete, which can end after the next map has been uploaded.
    setValue("imageUrl", "", { shouldValidate: true });
    await deleteCurrentUpload();
  };

  const handleCancel = () => {
    void deleteCurrentUpload();
    reset();
    setIsDialogOpen(false);
  };

  return {
    // Dialog state
    isDialogOpen,
    setIsDialogOpen: handleDialogOpenChange,
    handleDialogOpenChange,

    // Form
    register,
    handleSubmit,
    errors,
    isSubmitting,
    setError,
    pickedFile,

    // Upload
    isUploading,
    handleFileInputChange,

    // Handlers
    onSubmit,
    handleRemoveImage,
    handleCancel,
  } as const;
}
