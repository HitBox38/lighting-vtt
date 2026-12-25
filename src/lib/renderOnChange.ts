import { Ticker, UPDATE_PRIORITY, type Application, type Container, type RenderGroup, type Renderer } from "pixi.js";

/** How often a sleeping canvas is drawn anyway, so that a change that failed to wake it shows within this time. */
export const SAFETY_DRAW_MS = 1000;

/** Without a GPU a draw takes about a second of CPU time, so only one safety check in this many draws unconditionally. */
export const SOFTWARE_SAFETY_CHECKS = 5;

/** Ticker time awake after the last draw, so a run of small changes does not keep stopping and starting the loop. */
export const AWAKE_MS = 500;

interface Loop {
  wake: () => void;
  setPaused: (paused: boolean) => void;
}

const loops = new WeakMap<Application, Loop>();
const requested = new WeakSet<Application>();
const wakers = new WeakMap<RenderGroup, () => void>();
let canvasCount = 0;

/** True when the browser draws on the CPU: Chrome, Windows and Mesa name their software renderers like this. */
function usesSoftwareGraphics(renderer: Renderer): boolean {
  if (!("gl" in renderer)) return false;
  const info = renderer.gl.getExtension("WEBGL_debug_renderer_info");
  return info !== null && /swiftshader|basic render|llvmpipe|softpipe/i.test(String(renderer.gl.getParameter(info.UNMASKED_RENDERER_WEBGL)));
}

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

/**
 * Call `wake` whenever Pixi records a change below `group`. Pixi has no public event for this, so
 * it intercepts the three undocumented RenderGroup members that every change goes through:
 * `structureDidChange`, `onChildUpdate` and `onChildViewUpdate`.
 */
function watchChanges(group: RenderGroup, wake: () => void): void {
  if (!wakers.has(group)) {
    const changed = () => wakers.get(group)?.();
    for (const method of ["onChildUpdate", "onChildViewUpdate"] as const) {
      const record = group[method];
      group[method] = (child: Container) => {
        record.call(group, child);
        changed();
      };
    }
    let structureDidChange = group.structureDidChange;
    Object.defineProperty(group, "structureDidChange", {
      get: () => structureDidChange,
      set: (value: boolean) => {
        structureDidChange = value;
        if (value) changed();
      },
    });
  }
  // Pixi reuses render groups, so a group can move to another application.
  wakers.set(group, wake);
  for (const child of group.renderGroupChildren) watchChanges(child, wake);
}

/** Draw the next frame. Only needed for changes Pixi does not record, such as shader uniforms. */
export function requestFrame(app: Application): void {
  requested.add(app);
  loops.get(app)?.wake();
}

/** Stop or resume a canvas. Use this instead of its ticker, which a stage change would start again. */
export function setPaused(app: Application, paused: boolean): void {
  loops.get(app)?.setPaused(paused);
}

/**
 * Pixi redraws the whole canvas on every display refresh. This replaces that with a redraw only
 * when the stage changed or a frame was requested. Shortly after the last redraw the ticker stops,
 * because asking for an animation frame costs CPU even when nothing is drawn. Any change restarts it.
 */
export function renderOnChange(app: Application): void {
  if (loops.has(app)) return;

  let paused = false;
  let idleMs = 0;
  let safetyChecks = 0;
  let software: boolean | undefined;
  let safetyTimer: ReturnType<typeof setTimeout> | undefined;

  const wake = () => {
    // The ticker is null once the application is destroyed.
    if (paused || !app.ticker || app.ticker.started) return;
    clearTimeout(safetyTimer);
    idleMs = 0;
    app.ticker.start();
  };
  const safetyDraw = () => {
    if (paused || !app.ticker || app.ticker.started) return;
    safetyTimer = setTimeout(safetyDraw, SAFETY_DRAW_MS);
    if (document.hidden) return;
    software ??= usesSoftwareGraphics(app.renderer);
    if (!software || ++safetyChecks % SOFTWARE_SAFETY_CHECKS === 0) requested.add(app);
    app.ticker.update();
  };
  loops.set(app, {
    wake,
    setPaused: (value) => {
      if (paused === value) return;
      paused = value;
      if (!paused) return wake();
      clearTimeout(safetyTimer);
      app.ticker?.stop();
    },
  });

  const redraw = () => requestFrame(app);
  const destroyed = new AbortController();
  app.renderer.on("resize", redraw);
  app.canvas.addEventListener("webglcontextrestored", redraw, { signal: destroyed.signal });
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) redraw();
  }, { signal: destroyed.signal });
  // Destroying the application destroys its stage.
  app.stage.once("destroyed", () => {
    clearTimeout(safetyTimer);
    destroyed.abort();
    if (--canvasCount > 0) return;
    Ticker.system.autoStart = true;
    Ticker.system.start();
  });

  // Every Pixi canvas shares the system ticker, which has its own animation loop. Run it from the
  // loops that are awake instead, so it sleeps exactly when all of them do. The last canvas to go
  // gives it back its own loop.
  canvasCount++;
  Ticker.system.autoStart = false;
  Ticker.system.stop();
  app.ticker.add(
    (ticker) => {
      // The browser gives every canvas the same time within a frame, so only the first one runs it.
      const now = ticker.lastTime + ticker.elapsedMS;
      if (now - Ticker.system.lastTime >= 1) Ticker.system.update(now);
    },
    undefined,
    UPDATE_PRIORITY.INTERACTION,
  );

  app.ticker.remove(app.render, app);
  app.ticker.add(
    (ticker) => {
      const { renderGroup } = app.stage;
      const changed = !renderGroup || hasPendingChanges(renderGroup);
      if (requested.delete(app) || changed) {
        idleMs = 0;
        // Only does something when a safety check found a change that failed to wake the loop.
        if (changed) wake();
        app.render();
        return;
      }
      if (!ticker.started) return;
      idleMs += ticker.deltaMS;
      if (idleMs < AWAKE_MS) return;
      watchChanges(renderGroup, wake);
      ticker.stop();
      safetyTimer = setTimeout(safetyDraw, SAFETY_DRAW_MS);
    },
    undefined,
    // Where Pixi's own render ran: after every listener that updates the stage.
    UPDATE_PRIORITY.LOW,
  );
}
