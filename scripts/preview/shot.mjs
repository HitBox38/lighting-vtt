// Screenshots many pages in one browser and reports their console errors.
//   node scripts/preview/shot.mjs [--out dir] [--url http://...] <route>[@WxH][@light] ...
//   node scripts/preview/shot.mjs home scene scene@390x844 library@1440x900@light
// Leave out the leading slash in Git Bash, which rewrites `/scene` into a Windows path.
// Without --url it starts serve.mjs and stops it afterwards. Exits 1 if a page logged an error or does not exist.
// For clicks and other steps, import `withPages` in a script of your own.
import { mkdir } from "node:fs/promises";
import { parseArgs } from "node:util";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";
import { pageUrl, parseJob, parseShots } from "./jobs.mjs";
import { startPreview } from "./serve.mjs";

/** Default headless Chrome draws WebGL on the CPU. These flags use the graphics card. */
const GPU_FLAGS = ["--use-angle=d3d11", "--enable-gpu", "--ignore-gpu-blocklist"];
const PARALLEL_PAGES = 4;
const LOAD_TIMEOUT_MS = 60_000;

/**
 * Opens each job ("route@WxH@light") and calls `visit(page, job)`. One browser and
 * one server serve every job, and both always stop. Returns the errors by job.
 */
export async function withPages(specs, visit, { url } = {}) {
  const queue = specs.map((spec) => typeof spec === "string" ? parseJob(spec) : spec);
  const preview = url ? undefined : await startPreview();
  const base = url ?? preview.url;
  let browser;
  const results = [];
  try {
    browser = await chromium.launch({
      channel: process.env.PREVIEW_BROWSER || (process.platform === "win32" ? "msedge" : "chrome"),
      args: process.platform === "win32" ? GPU_FLAGS : [],
    });
    const run = async (job) => {
      const errors = new Set();
      let context;
      try {
        context = await browser.newContext({ viewport: job.viewport, reducedMotion: "reduce" });
        await context.addInitScript((theme) => {
          // Effects run in a sandboxed frame that has no storage.
          if (window.origin === "null") return;
          localStorage.setItem("lighting-vtt:cookie-consent:v1", "rejected");
          localStorage.setItem("theme-storage", JSON.stringify({ state: { theme }, version: 0 }));
        }, job.theme);
        const page = await context.newPage();
        page.on("pageerror", (error) => errors.add(error.message));
        page.on("console", (message) => { if (message.type() === "error") errors.add(message.text()); });
        await page.goto(pageUrl(base, job.route), { waitUntil: "load", timeout: LOAD_TIMEOUT_MS });
        // Before React's first render the page is empty, which is not the same as loaded.
        // A player's scene on a phone has a canvas and icon buttons, but no text.
        await page.waitForFunction(() => {
          const root = document.getElementById("root");
          const text = root?.innerText.trim();
          return (text || root?.querySelector("canvas")) && !/^\s*Loading (page|scene)/m.test(text);
        }, undefined, { timeout: LOAD_TIMEOUT_MS });
        if (await page.locator("#not-found-main").count() > 0) errors.add(`No page at ${job.route}`);
        else if (job.route.startsWith("/scene")) await page.locator("canvas").first().waitFor({ timeout: LOAD_TIMEOUT_MS });
        // Maps, fonts and shaders appear shortly after the page itself.
        await page.waitForTimeout(1500);
        await visit(page, job);
      } catch (error) {
        errors.add(error instanceof Error ? error.message : String(error));
      } finally {
        await context?.close().catch(() => {}); // Fails only when the browser is already gone.
      }
      results.push({ job, errors: [...errors] });
    };
    // The first page fills Vite's cache; opened together, they would all wait on it.
    if (queue.length > 0) await run(queue.shift());
    await Promise.all(Array.from({ length: PARALLEL_PAGES }, async () => { while (queue.length > 0) await run(queue.shift()); }));
  } finally {
    await Promise.allSettled([browser?.close(), preview?.close()]);
  }
  return results;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  let jobs, options;
  try {
    const { values, positionals } = parseArgs({ allowPositionals: true, options: { out: { type: "string", default: ".tmp/shots" }, url: { type: "string" } } });
    if (positionals.length === 0) throw new Error("Name at least one page.");
    [jobs, options] = [parseShots(positionals), values];
  } catch (error) {
    console.error(`${error.message}\nUsage: node scripts/preview/shot.mjs [--out dir] [--url http://...] <route>[@WxH][@light] ...`);
    process.exit(2);
  }
  await mkdir(options.out, { recursive: true });
  const results = await withPages(jobs, (page, job) => page.screenshot({ path: `${options.out}/${job.name}.png` }), { url: options.url });
  for (const { job, errors } of results) console.log(`${options.out}/${job.name}.png${errors.map((error) => `\n  ${error.slice(0, 300)}`).join("")}`);
  process.exit(results.some(({ errors }) => errors.length > 0) ? 1 : 0);
}
