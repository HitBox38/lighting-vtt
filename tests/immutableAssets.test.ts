import { expect, test } from "bun:test";
import vercel from "../vercel.json";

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
