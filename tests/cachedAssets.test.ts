import { expect, test } from "bun:test";
import { build, type Rolldown } from "vite";
import vercel from "../vercel.json";

test("a deploy does not put its release value in the scripts, only in the pages", async () => {
  const release = "0123456789abcdef0123456789abcdef01234567";
  const env = {
    // Vercel sets both of these on every deploy.
    VERCEL_GIT_COMMIT_SHA: release, VITE_VERCEL_GIT_COMMIT_SHA: release,
    VITE_CONVEX_URL: "https://test.convex.cloud", VITE_CONVEX_SITE_URL: "https://test.convex.site",
  };
  const old = Object.keys(env).map(key => [key, process.env[key]] as const);
  Object.assign(process.env, env);
  // Without the pages this takes about 3 seconds instead of 30. Clerk, which copies every variable into the scripts, is still in.
  const { output } = await build({
    logLevel: "error",
    build: { write: false, minify: false, sourcemap: false, rolldownOptions: { external: ["./App.tsx"] } },
  }).finally(() => {
    for (const [key, value] of old) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }) as Rolldown.RolldownOutput;

  const pages = output.filter(file => file.fileName.endsWith(".html"));
  expect(pages.map(page => page.fileName).sort()).toEqual(["effects/index.html", "index.html", "privacy/index.html", "terms/index.html"]);
  for (const page of pages) expect(String("source" in page && page.source)).toContain(`<meta name="app-release" content="${release}">`);
  expect(output.filter(file => file.type === "chunk" && file.code.includes(release)).map(file => file.fileName)).toEqual([]);
}, 120_000);

test("only assets that exist are cached for a year", () => {
  // Rules after `hit` run once a file was found. In `headers` the rule would also cache a 404 for a year.
  const hit = vercel.routes.findIndex(route => route.handle === "hit");
  expect(vercel.routes.slice(0, hit).some(route => route.headers?.["Cache-Control"])).toBe(false);
  expect(vercel.routes.slice(hit + 1)).toEqual([
    { src: "/assets/(.*)", headers: { "Cache-Control": "public, max-age=31536000, immutable" }, continue: true },
  ]);
  const fallback = new RegExp(`^${vercel.rewrites.at(-1)?.source}$`);
  expect(fallback.test("/scene")).toBe(true);
  expect(fallback.test("/assets/index-12345678.js")).toBe(false);
});
