// Screenshots many pages in one browser and reports their console errors.
//   node scripts/preview/shot.mjs [--out dir] [--url http://...] <route>[@WxH][@light] ...
//   node scripts/preview/shot.mjs home scene scene@390x844 library@1440x900@light
// Routes have no leading slash, because Git Bash rewrites `/scene` into a Windows path.
// Without --url it starts serve.mjs and stops it afterwards. Exits 1 if a page logged an error.
// For clicks and other steps, import `withPages` in a script of your own.
import { mkdir } from "node:fs/promises";
import { parseArgs } from "node:util";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";
import { startPreview } from "./serve.mjs";

/** Default headless Chrome draws WebGL on the CPU. These flags use the graphics card. */
const GPU_FLAGS = ["--use-angle=d3d11", "--enable-gpu", "--ignore-gpu-blocklist"];
const PARALLEL_PAGES = 4;

const SHORTCUTS = { home: "", scene: "scene?id=preview", join: "join/previewinvite" };

function parseJob(spec) {
  const [path, ...options] = spec.split("@");
  const route = path.replace(/^\/+/, "");
  const size = options.find((option) => /^\d+x\d+$/.test(option)) ?? "1440x900";
  const [width, height] = size.split("x").map(Number);
  return { route: `/${SHORTCUTS[route] ?? route}`, viewport: { width, height }, theme: options.includes("light") ? "light" : "dark", name: spec.replace(/^\/+/, "").replace(/[^\w-]+/g, "-") || "home" };
}

/**
 * Opens each job ("route@WxH@light") and calls `visit(page, job)`. One browser and
 * one server serve every job, and both always stop. Returns the errors by job.
 */
export async function withPages(specs, visit, { url } = {}) {
  const preview = url ? undefined : await startPreview();
  const base = url ?? preview.url;
  let browser;
  const results = [];
  try {
    browser = await chromium.launch({
      channel: process.env.PREVIEW_BROWSER ?? (process.platform === "win32" ? "msedge" : "chrome"),
      args: process.platform === "win32" ? GPU_FLAGS : [],
    });
    const queue = specs.map(parseJob);
    const run = async (job) => {
      const errors = new Set();
      const context = await browser.newContext({ viewport: job.viewport, reducedMotion: "reduce" });
      try {
        await context.addInitScript((theme) => {
          // Effects run in a sandboxed frame that has no storage.
          if (window.origin === "null") return;
          localStorage.setItem("lighting-vtt:cookie-consent:v1", "rejected");
          localStorage.setItem("theme-storage", JSON.stringify({ state: { theme }, version: 0 }));
        }, job.theme);
        // The one backend call that does not go through Convex: the upload limits.
        await context.route("https://preview.convex.site/**", (route) => route.fulfill({ json: [], headers: { "access-control-allow-origin": "*" } }));
        const page = await context.newPage();
        page.on("pageerror", (error) => errors.add(error.message));
        page.on("console", (message) => { if (message.type() === "error") errors.add(message.text()); });
        await page.goto(base + job.route, { waitUntil: "load" });
        await page.getByText(/^Loading (page|scene)/).first().waitFor({ state: "detached", timeout: 60_000 });
        if (job.route.startsWith("/scene")) await page.locator("canvas").first().waitFor({ timeout: 60_000 });
        // Maps, fonts and shaders appear shortly after the page itself.
        await page.waitForTimeout(1500);
        await visit(page, job);
      } catch (error) {
        errors.add(error.message);
      } finally {
        await context.close();
      }
      results.push({ job, errors: [...errors] });
    };
    // The first page fills Vite's cache; opened together, they would all wait on it.
    if (queue.length > 0) await run(queue.shift());
    await Promise.all(Array.from({ length: PARALLEL_PAGES }, async () => { while (queue.length > 0) await run(queue.shift()); }));
  } finally {
    await browser?.close();
    await preview?.close();
  }
  return results;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { values, positionals } = parseArgs({ allowPositionals: true, options: { out: { type: "string", default: ".tmp/shots" }, url: { type: "string" } } });
  if (positionals.length === 0) {
    console.error("Usage: node scripts/preview/shot.mjs [--out dir] [--url http://...] <route>[@WxH][@light] ...");
    process.exit(2);
  }
  await mkdir(values.out, { recursive: true });
  const results = await withPages(positionals, (page, job) => page.screenshot({ path: `${values.out}/${job.name}.png` }), { url: values.url });
  for (const { job, errors } of results) console.log(`${values.out}/${job.name}.png${errors.map((error) => `\n  ${error.slice(0, 300)}`).join("")}`);
  process.exit(results.some(({ errors }) => errors.length > 0) ? 1 : 0);
}
