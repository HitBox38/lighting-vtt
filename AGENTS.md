## Learned User Preferences

- For PostHog, use the `usePostHog` hook in React components and hooks; keep a small `posthog-js`-based `capture` helper in `src/lib/analytics.ts` only for non-React code such as Zustand store subscribers.
- Do not drop production runtime optimizations (for example React Compiler on production `vite build`) purely to speed up builds unless the user explicitly accepts that tradeoff; production performance matters alongside build time.

## Browser Checks

- Do not write a new server, Clerk or Convex stub, or browser launcher. `node scripts/preview/shot.mjs <route>[@WxH][@light] ...` screenshots any page without a backend and reports console errors. Pass every page in one call.
- For clicks and drags, import `withPages` from `scripts/preview/shot.mjs` in a throwaway script under `.tmp/`.
- If the `heavy` command exists on this machine, run these as `heavy browser node ...`.

## Learned Workspace Facts

- UploadThing uploads are handled through Convex (Node) actions; `UPLOADTHING_TOKEN` must be set in the Convex deployment environment (e.g. Convex dashboard for the deployment that matches prod), not only on the static frontend host, or uploads fail with a missing token error.
- The frontend should use `VITE_CONVEX_SITE_URL` (the `.convex.site` HTTP host) for UploadThing client configuration, not the `.convex.cloud` URL.
