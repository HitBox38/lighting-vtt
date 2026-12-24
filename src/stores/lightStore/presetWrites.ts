import type { LightPreset } from "@shared/index";

import type { LightStoreState } from "@/stores/lightStore/types";

interface PresetWrite {
  id: string;
  /** The preset to store, or null to delete it. */
  preset: LightPreset | null;
  /** The active preset when the change was made. */
  activeBefore: string | null;
}

type PresetState = Pick<LightStoreState, "presets" | "activePresetId">;

const applyWrite = (presets: LightPreset[], { id, preset }: PresetWrite) => {
  if (!preset) return presets.filter((candidate) => candidate.id !== id);
  return presets.some((candidate) => candidate.id === id)
    ? presets.map((candidate) => (candidate.id === id ? preset : candidate))
    : [...presets, preset];
};

/** Preset changes show at once; this takes back the ones the server refuses. */
export const createPresetWrites = (getState: () => PresetState, setState: (state: PresetState) => void) => {
  /** The server's presets as far as known, and the changes it has not answered yet. */
  let stored: LightPreset[] = [];
  let pending: PresetWrite[] = [];
  /** The latest delete that left no preset active; only that one may make its preset active again. */
  let lastDeselect: PresetWrite | null = null;

  return {
    reset: (presets: LightPreset[]) => {
      stored = presets;
      pending = [];
    },
    /** Returns the callback that takes the server's answer. */
    track: (write: PresetWrite) => {
      pending = [...pending, write];
      if (!write.preset && write.activeBefore === write.id) lastDeselect = write;
      return (saved: boolean) => {
        // Loading a scene replaces the presets, so older answers no longer apply.
        if (!pending.includes(write)) return;
        pending = pending.filter((candidate) => candidate !== write);
        if (saved) {
          stored = applyWrite(stored, write);
          return;
        }
        // Replaying what is left keeps other changes, also newer ones to the same preset.
        const presets = pending.reduce(applyWrite, stored);
        const exists = (id: string | null) => presets.some((preset) => preset.id === id);
        let { activePresetId } = getState();
        if (activePresetId === write.id && !exists(write.id)) {
          activePresetId = exists(write.activeBefore) ? write.activeBefore : null;
        } else if (activePresetId === null && write === lastDeselect && exists(write.id)) {
          activePresetId = write.id;
        }
        setState({ presets, activePresetId });
      };
    },
  };
};
