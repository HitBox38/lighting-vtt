import { compareValues, type Value } from "convex/values";

/** One item that a tab added, changed or removed, and which of its fields. The new values are in the scene next to it. */
export type ItemEdit = { id: string; fields: string[] };
type Fields = Record<string, Value | undefined>;

/**
 * Puts a tab's own edits into the items as they are stored now, which another tab or device may have changed since.
 * The newest edit of the same field wins, and an item that was edited here but removed elsewhere stays.
 * `unseen`: the stored items also had something that this tab does not show yet.
 */
export function mergeItems<T extends { id: string }>(stored: T[], sent: T[], edits: ItemEdit[], isMovedByPlayer: (id: string) => boolean = () => false) {
  const fieldsById = new Map(edits.map(({ id, fields }) => [id, fields]));
  const storedById = new Map(stored.map((item) => [item.id, item]));
  const sentIds = new Set(sent.map(({ id }) => id));
  const added = stored.filter(({ id }) => !sentIds.has(id) && !fieldsById.has(id));
  let unseen = added.length > 0;

  // In the tab's order, so with a single tab the result is exactly what it sent.
  const items = sent.flatMap((item) => {
    const current = storedById.get(item.id);
    const fields = fieldsById.get(item.id);
    if (!current) {
      unseen ||= !fields;
      return fields ? [item] : [];
    }
    const merged: Fields = { ...current };
    for (const field of fields ?? []) merged[field] = (item as Fields)[field];
    unseen ||= Object.keys(current).some((field) => compareValues(merged[field], (item as Fields)[field]) !== 0
      // Every DM tab receives the moves of players by itself.
      && !((field === "x" || field === "y") && isMovedByPlayer(item.id)));
    return [merged as unknown as T];
  });
  return { items: [...items, ...added], unseen };
}
