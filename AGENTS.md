## Learned User Preferences

- For PostHog, use the `usePostHog` hook in React components and hooks; keep a small `posthog-js`-based `capture` helper in `src/lib/analytics.ts` only for non-React code such as Zustand store subscribers.
- Do not drop production runtime optimizations (for example React Compiler on production `vite build`) purely to speed up builds unless the user explicitly accepts that tradeoff; production performance matters alongside build time.

## Checking Changes

Checks share one CPU with every other session, so run each one once.

- While editing, run only what the change touches, directly: `bunx --no-install tsc -b` (3 s), `bunx --no-install eslint <files>`, `bun test --tsconfig-override tsconfig.app.json <test files>`.
- Before handing over a commit, run `bun run check` once. It covers types, lint, tests and the bundle in parallel, so do not run those separately as well.
- If the `heavy` command exists on this machine, run full checks as `heavy job bun run check` and anything that opens a browser as `heavy browser <command>`. One call per batch: each call queues again.
- When reviewing, read the author's check result for that commit instead of repeating it, and run only the tests you add.
- Launch headless browsers with `--use-angle=d3d11 --enable-gpu --ignore-gpu-blocklist` on Windows. Otherwise the CPU draws the canvas. Use one browser for all pages, and close it and any server you started.

## Worktrees

- For a second checkout, nest it: `git worktree add .tmp/wt/<name> <branch>`. `.tmp` is ignored by git, and packages resolve from the parent's `node_modules`, so it needs no `bun install`. Install there only when its `bun.lock` differs from the parent's.
- Never run installs in parallel. Each one writes tens of thousands of files.
- Remove a worktree when its branch is merged: `git worktree remove .tmp/wt/<name>`.

## Learned Workspace Facts

- UploadThing uploads are handled through Convex (Node) actions; `UPLOADTHING_TOKEN` must be set in the Convex deployment environment (e.g. Convex dashboard for the deployment that matches prod), not only on the static frontend host, or uploads fail with a missing token error.
- The frontend should use `VITE_CONVEX_SITE_URL` (the `.convex.site` HTTP host) for UploadThing client configuration, not the `.convex.cloud` URL.

## Browser Checks

- Do not write a new server, Clerk or Convex stub, or browser launcher. `node scripts/preview/shot.mjs <route>[@WxH][@light] ...` screenshots any page without a backend and reports console errors. Pass every page in one call.
- For clicks and drags, import `withPages` from `scripts/preview/shot.mjs` in a throwaway script under `.tmp/`.
- If the `heavy` command exists on this machine, run these as `heavy browser node ...`.
