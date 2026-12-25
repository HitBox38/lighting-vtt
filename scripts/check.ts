/**
 * Everything a finished change must pass, run once and in parallel: `bun run check`.
 * Prints one line per step, and full output only for steps that fail.
 */
const bunx = [process.execPath, "x", "--no-install"];
const steps: Array<[name: string, command: string[]]> = [
  ["types", [...bunx, "tsc", "-b"]],
  ["convex types", [...bunx, "tsc", "--noEmit", "-p", "convex/tsconfig.json"]],
  ["lint", [process.execPath, "run", "lint"]],
  ["tests", [process.execPath, "run", "test:workshop"]],
  // Bundles only: `bun run build` also type-checks again and handles release source maps.
  ["bundle", [...bunx, "vite", "build", "--outDir", ".tmp/check-dist", "--emptyOutDir"]],
];
// The bundle is thrown away, so it does not need a real backend.
const bundleEnv = { ...process.env, VITE_CONVEX_URL: "https://check.convex.cloud", VITE_CONVEX_SITE_URL: "https://check.convex.site" };

const failed = (await Promise.all(steps.map(async ([name, command]) => {
  const start = performance.now();
  const child = Bun.spawn(command, { env: name === "bundle" ? bundleEnv : process.env, stdout: "pipe", stderr: "pipe" });
  const [stdout, stderr, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
  console.log(`${code === 0 ? "ok  " : "FAIL"} ${name} (${((performance.now() - start) / 1000).toFixed(1)}s)`);
  return code === 0 ? [] : [`\n===== ${name} =====\n${stdout}${stderr}`];
}))).flat();

for (const output of failed) console.error(output);
process.exit(failed.length > 0 ? 1 : 0);
