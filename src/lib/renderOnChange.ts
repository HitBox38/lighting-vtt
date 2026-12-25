import { UPDATE_PRIORITY, type Application, type RenderGroup } from "pixi.js";

/** Longest an unchanged canvas goes without a redraw, in case a change was missed. */
export const MAX_IDLE_MS = 500;

const installed = new WeakSet<Application>();
const requested = new WeakSet<Application>();

/** True when Pixi has recorded a change below `group` that the last render did not draw. */
export function hasPendingChanges(group: RenderGroup | null | undefined): boolean {
  // Pixi creates the stage's render group on the first render.
  if (!group) return true;
  if (group.structureDidChange || group.childrenRenderablesToUpdate.index > 0) return true;
  for (const depth in group.childrenToUpdate) {
    if (group.childrenToUpdate[depth].index > 0) return true;
  }
  return group.renderGroupChildren.some(hasPendingChanges);
}

/** Draw the next frame. Only needed for changes Pixi does not record, such as shader uniforms. */
export function requestFrame(app: Application): void {
  requested.add(app);
}

/**
 * Pixi redraws the whole canvas on every display refresh. This replaces that with
 * a redraw only when the stage or canvas size changed, or a frame was requested.
 * The ticker keeps running, so its other listeners are unaffected.
 */
export function renderOnChange(app: Application): void {
  if (installed.has(app)) return;
  installed.add(app);

  let width = 0;
  let height = 0;
  let resolution = 0;
  let renderedAt = -Infinity;
  app.ticker.remove(app.render, app);
  app.ticker.add(
    () => {
      const { renderer } = app;
      const now = performance.now();
      const resized = renderer.width !== width || renderer.height !== height || renderer.resolution !== resolution;
      if (!resized && !requested.has(app) && now - renderedAt < MAX_IDLE_MS && !hasPendingChanges(app.stage.renderGroup)) return;
      requested.delete(app);
      ({ width, height, resolution } = renderer);
      renderedAt = now;
      app.render();
    },
    undefined,
    // Where Pixi's own render ran: after every listener that updates the stage.
    UPDATE_PRIORITY.LOW,
  );
}
