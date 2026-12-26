// Keep the editor's remove action independent of the lazy signup dialog and its validators.
export const draftKey = "lighting-vtt:landing-draft";

export function forgetDraft() {
  try { sessionStorage.removeItem(draftKey); } catch { /* Storage can be disabled. */ }
}
