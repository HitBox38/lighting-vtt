// Long enough for one full turn of the portal's 8 s vortex.
export const restAfter = 10_000;

/** Endless animations make the browser redraw at the full refresh rate, even with nobody there. */
export function restWhenIdle(onChange: (resting: boolean) => void, signal: AbortSignal) {
  let resting = false;
  let timer: ReturnType<typeof setTimeout>;
  function wake() {
    clearTimeout(timer);
    timer = setTimeout(() => onChange(resting = true), restAfter);
    if (resting) onChange(resting = false);
  }
  // Assistive technology can send a click without any pointer or key event.
  for (const type of ["pointermove", "pointerdown", "keydown", "click", "wheel", "scroll"]) {
    window.addEventListener(type, wake, { signal, capture: true, passive: true });
  }
  document.addEventListener("visibilitychange", wake, { signal });
  signal.addEventListener("abort", () => clearTimeout(timer));
  wake();
  return wake;
}
