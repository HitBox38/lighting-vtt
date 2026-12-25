// Turns command-line arguments into pages to open. Kept free of Vite and Playwright so tests load it quickly.

const SHORTCUTS = { home: "", scene: "scene?id=preview", join: "join/previewinvite" };

/** "library@390x844@light" -> the page to open and how. */
export function parseJob(spec) {
  const [path, ...options] = spec.split("@");
  const route = path.replace(/^\/+/, "");
  const job = {
    route: `/${Object.hasOwn(SHORTCUTS, route) ? SHORTCUTS[route] : route}`,
    viewport: { width: 1440, height: 900 },
    theme: "dark",
    name: spec.replace(/^\/+/, "").replace(/[^\w-]+/g, "-") || "home",
  };
  for (const option of options) {
    const size = /^([1-9]\d*)x([1-9]\d*)$/.exec(option);
    if (size) job.viewport = { width: Number(size[1]), height: Number(size[2]) };
    else if (option === "light" || option === "dark") job.theme = option;
    else throw new Error(`"${spec}": expected @WIDTHxHEIGHT, @light or @dark, not "@${option}".`);
  }
  return job;
}

/** Jobs whose screenshots get different file names. */
export function parseShots(specs) {
  const jobs = new Map();
  for (const spec of new Set(specs)) {
    const job = parseJob(spec);
    if (jobs.has(job.name)) throw new Error(`"${spec}" and another page would both be saved as ${job.name}.png.`);
    jobs.set(job.name, job);
  }
  return [...jobs.values()];
}

/** Vite prints its address with a trailing slash; the router does not match "//scene". */
export const pageUrl = (base, route) => base.replace(/\/+$/, "") + route;

/** Minutes until the server stops, or null when the argument is not usable. Node timers hold at most 2^31 - 1 ms. */
export function parseMinutes(value = "30") {
  const minutes = Number(value);
  return minutes > 0 && minutes * 60_000 < 2 ** 31 ? minutes : null;
}
