import { shallow } from "zustand/shallow";

// `compareValues` from Convex does the same but is about 10x slower, and this runs on every synced drag move.
const isEqual = (a: unknown, b: unknown): boolean => {
  if (Object.is(a, b)) return true;
  if (typeof a !== "object" || typeof b !== "object" || !a || !b) return false;
  const entries = Object.entries(a);
  return (
    entries.length === Object.keys(b).length &&
    entries.every(([key, value]) => key in b && isEqual(value, b[key as keyof typeof b]))
  );
};

/** Synced state arrives as fresh copies. Keeps the current objects where nothing changed, so only real changes redraw. */
export const keepUnchanged = <T extends { id: string }>(current: T[], incoming: T[]): T[] => {
  const currentById = new Map(current.map((item) => [item.id, item]));
  const next = incoming.map((item) => {
    const existing = currentById.get(item.id);
    return existing && isEqual(existing, item) ? existing : item;
  });
  return shallow(current, next) ? current : next;
};
