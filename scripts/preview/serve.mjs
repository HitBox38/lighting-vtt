// Serves the app with sample data in place of Clerk and Convex, so any page opens
// without an account or a backend.
//   node scripts/preview/serve.mjs [minutes]   Prints the URL and stops by itself (default 30 minutes).
import { fileURLToPath } from "node:url";
import path from "node:path";
import { createServer } from "vite";
import { parseMinutes } from "./jobs.mjs";

const root = fileURLToPath(new URL("../..", import.meta.url));
const stub = (name) => fileURLToPath(new URL(`stubs/${name}.tsx`, import.meta.url));
const alias = {
  "convex/react-clerk": stub("convexReact"),
  "convex/react": stub("convexReact"),
  "@clerk/react": stub("clerkReact"),
};

export async function startPreview() {
  Object.assign(process.env, {
    VITE_CLERK_PUBLISHABLE_KEY: "pk_test_preview",
    VITE_CONVEX_URL: "https://preview.invalid",
    // Uploads are the one backend call outside Convex's client. Empty sends them to this server.
    VITE_CONVEX_SITE_URL: "",
    VITE_PUBLIC_POSTHOG_KEY: "",
  });
  const server = await createServer({
    root,
    configFile: path.join(root, "vite.config.ts"),
    // Not the cache `bun dev:frontend` uses: that one holds the real packages.
    cacheDir: path.join(root, "node_modules/.vite-preview"),
    logLevel: "silent",
    plugins: [{
      name: "preview-stubs",
      enforce: "pre",
      resolveId: (id) => alias[id],
      configureServer: ({ middlewares }) => {
        middlewares.use("/api", (_request, response) => { response.setHeader("content-type", "application/json").end("[]"); });
      },
    }],
    // Port 0 picks a free port, so several checkouts can run at once.
    server: { port: 0, hmr: false, watch: null },
    optimizeDeps: { exclude: Object.keys(alias) },
  });
  await server.listen();
  return { url: server.resolvedUrls.local[0], close: () => server.close() };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const minutes = parseMinutes(process.argv[2]);
  if (minutes === null) {
    console.error("Usage: node scripts/preview/serve.mjs [minutes]");
    process.exit(2);
  }
  const { url, close } = await startPreview();
  console.log(`${url}  (stops in ${minutes} min)`);
  setTimeout(() => close().finally(() => process.exit()), minutes * 60_000);
}
