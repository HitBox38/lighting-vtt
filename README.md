# Lighting VTT

A high-performance 2D Virtual Tabletop (VTT) application designed for TV/Table gaming setups. Built with modern web technologies to deliver smooth map rendering and dynamic lighting effects.

## Features

### 🗺️ Map Layer

- Display large map images with smooth pan and zoom capabilities
- Optimized for high-performance rendering of detailed game maps

### 💡 Dynamic Lighting System

- **Darkness Layer (Fog)**: Render a complete darkness overlay
- **Light Sources**: Cut out illumination from the darkness layer
- **Light Types**:
  - **Radial**: Simple circular light around a point
  - **Conic**: Cone-shaped light from source to target point

### 🎭 Scene Presets

- Save current lighting configurations as reusable "Scenes"
- Instant switching between saved lighting setups
- Random scene transitions for dynamic gameplay

## Legal pages and Clerk

Public legal pages are served at `/privacy` and `/terms`, with links in the
landing footer and Clerk authentication forms. Edit the operator name and
contact email in `src/lib/legal.ts`; both documents use those shared values.
The policy text and its update date live in `src/pages/LegalPage/`.

Clerk links to these documents; it does not host or generate them. For the
Clerk-hosted Account Portal, configure the full production URLs on the Clerk
Dashboard's **Legal** page. Enable **Require express consent to legal documents**
there if sign-up must include an acceptance checkbox. The frontend link
configuration does not enable that requirement or record acceptance by itself.
See [Clerk legal compliance](https://clerk.com/docs/guides/secure/legal-compliance).

Before publishing, review the document wording against your actual operating
practices, especially provider retention, international transfers, and analytics
consent requirements. Adding these pages does not implement a cookie consent
flow or automatic deletion of application data when a Clerk account is deleted.

## Tech Stack

- **Frontend**: React 19 with TypeScript 7
- **Build Tool**: Vite
- **Runtime**: Bun 1.5.0
- **State Management**: Zustand
- **UI Framework**: TailwindCSS + shadcn/ui
- **Rendering Engine**: Pixi.js v8 + @pixi/react
- **Architecture**: Component-based with serializable state for future database integration

## Getting Started

### Prerequisites

- [Bun](https://bun.com/) 1.5.0 (run `bun upgrade` to update your installation)
- Node.js 24 LTS (for tooling compatibility)

### Installation

1. Clone the repository:

```bash
git clone https://github.com/HitBox38/lighting-vtt
cd lighting-vtt
```

2. Install dependencies:

```bash
bun install --frozen-lockfile
```

3. Start the development server:

```bash
bun run dev
```

4. Open [http://localhost:5173](http://localhost:5173) in your browser

### Build for Production

```bash
bun run build
```

### Dependency tooling

Bun is the package manager; commit `bun.lock` when updating dependencies. The
`packageManager` field and the project Bun dependency track Bun 1.5.0.

`react-native` is overridden with the empty package in `third_party/empty-package`,
so a peer dependency cannot pull it into this web app. No current dependency
requests it.

`bun run build` uses TypeScript 7 (`tsc`). The `typescript` package name aliases
`@typescript/typescript6` so ESLint and other compiler-API consumers use the
compatible TypeScript 6 API. `@typescript/native` supplies TypeScript 7 without
an executable name collision. Vite 8 uses Rolldown, with the Babel React Compiler
preset enabled for production builds as well as development.

Checks: `bun run check` runs the type checks (app and Convex), lint, tests, and
a throwaway production bundle in parallel, and prints output only for failures.

Workpool upgrade: 0.5 changes the queue format, so a deployment that has run it
cannot go back to 0.4. When upgrading a deployment from a version before 0.4.15,
first deploy 0.4.15 and run
`bunx convex run --component thumbnailWorkpool migrations:backfillPendingStartIds`.
See the [Workpool changelog](https://github.com/get-convex/workpool/blob/main/CHANGELOG.md).

Keep `@babel/core` on version 7 until `babel-plugin-react-compiler` supports Babel 8.
With Babel 8 it skips some components without an error, including the main scene layers;
`tests/reactCompiler.test.ts` checks for that.

### Tiles for large maps

Off unless `MAP_TILES=true` is set in the Convex environment. Then a map longer than 4096 px opens
as a 2048 px overview, and the 512 px tiles in view load on top of it. They come from the full map
or, when zoomed out, from a copy at half its size (and at a quarter for maps over 10240 px). Smaller
maps never change, and neither do maps that need more than 321 files, such as one of 8193 x 8192 or
12000 x 6000 px.

- **Making tiles:** when the creator opens such a scene on a computer, the page cuts the map it
  already has in memory, in the background, and uploads the files. Phones and tablets never cut.
  Until then, and wherever tiles fail, everyone gets the original map, which is always kept.
- **Storage:** the tiles take about as much room as the original and count toward the creator's
  500 MB. An 8192 px map is 321 files. UploadThing calls back once for each, and every callback
  runs three Convex functions, so tiling one such map costs about 960 function calls, once.
- **Unfinished uploads** are never shown. Their files are deleted after a failure, or once no file
  has arrived for 5 to 10 minutes because the tab was closed. The browser does not wait for the
  callbacks: the server shows the tiles when the last one is in.
- **Memory:** `src/components/templates/GameCanvas/mapTileLayer.ts` has the limits, 64 MB of tiles
  on touch devices and 192 MB on others. A view that could need more comes from the smaller copy, so
  on phones and tablets it is a little softer just past the zoom where the full map would be needed.
- **Limits:** custom effects that call `sampleMap()` see the overview. Safari cannot encode WebP,
  so a creator who only uses Safari gets no tiles, and neither do maps with see-through parts.

Unsetting the variable brings back the original maps at once; stored tiles stay for later.

### Preview Production Build

```bash
bun run preview
```

### Screenshots without a backend

```bash
node scripts/preview/shot.mjs home scene join scene@390x844 library@1440x900@light
```

This serves the app with sample data in place of Clerk and Convex, screenshots every
page into `.tmp/shots` in one browser, and prints console errors. It needs Edge
(Windows) or Chrome; set `PREVIEW_BROWSER` to use another Playwright channel.
`node scripts/preview/serve.mjs` only serves the pages, and stops after 30 minutes.
The sample data is in `scripts/preview/stubs/convexReact.tsx`.

### Vercel previews

Vercel redirects incoming HTTP traffic to HTTPS and supplies HSTS. The response
header in `vercel.json` also upgrades browser HTTP resource requests to HTTPS;
resources without HTTPS support fail to load. This browser policy does not
control outbound requests from Convex actions or links to other websites.

All frontend builds (including previews) require absolute HTTPS values for
`VITE_CONVEX_URL` and `VITE_CONVEX_SITE_URL`, and for
`VITE_PUBLIC_POSTHOG_HOST` when configured. Validation runs before bundling;
the Vite development server still allows local HTTP endpoints.

`vercel.json` pins the install to Bun 1.5.0 with a frozen lockfile and runs
`convex deploy` before completing the deployment. Convex supplies both
`VITE_CONVEX_URL` and `VITE_CONVEX_SITE_URL` to the frontend build, so uploads
target the same backend as the rest of the app.

Configure separate `CONVEX_DEPLOY_KEY` values in Vercel: the production key must
be scoped only to Production, and a Convex **preview deploy key** must be scoped
only to Preview. Convex selects an isolated preview backend using the Git branch
name. Never bypass Convex's production-key check for a preview build.

Use a Clerk development instance's `VITE_CLERK_PUBLISHABLE_KEY` in Vercel Preview.
Set the matching `CLERK_JWT_ISSUER_DOMAIN` in Convex's default environment
variables for preview deployments. Uploads also require `UPLOADTHING_TOKEN` in
the preview **Convex backend** environment. To exercise thumbnail generation,
enable `EFFECT_THUMBNAILS_ENABLED=true` there. Preview backends have their own
data. On fresh preview backends, Vercel builds seed the effects library after
the frontend build and before Convex's first schema push (`--cmd` runs before
the backend code is deployed).

Preview effect seeding runs through `scripts/seed-preview-effects.mjs` only when
`VERCEL_ENV=preview`. Production builds call the script too, but it exits before
contacting Convex. The script first lists the target's tables with `convex data`.
If any tables already exist, it skips seeding and preserves the preview's data.
This includes backends with an existing schema but no rows: snapshot IDs encode
table numbers that may conflict with that schema. Table-list failures stop the
build instead of treating an inaccessible backend as empty.

On a fresh backend, the script imports with `convex import --replace -y` into the
derived preview deployment ref `preview/<branch-with-slashes-as-dashes>` (for
example, `preview/cursor-effects-browse-facelift-5a3d`). Set
`CONVEX_PREVIEW_SEED_DEPLOYMENT` only if Vercel needs a fully qualified
`team:project:preview/...` deployment ref.

The import is effects-only. The script slims every source archive before import
and keeps only `effects`, `effectVersions`, `effectReleaseRollout`, `_storage`,
and `uploadedFiles`. It removes scenes, guest/player sessions, reports, and
thumbnail work queues; do not use `--replace-all` for this workflow.

There are two seed sources:

1. Preferred for automatic fresh previews: set `CONVEX_PROD_DEPLOY_KEY` in
   Vercel Preview. The script temporarily uses that key to run
   `convex export --prod --include-file-storage`, slims the export, then imports
   the effects-only archive into the preview deployment with the Preview-scoped
   `CONVEX_DEPLOY_KEY`.
2. Fallback: commit `convex/seed/effects-library.zip`. To refresh it from a
   trusted machine with production access:

   ```bash
   CONVEX_DEPLOY_KEY=<production deploy key> \
     bunx --bun convex export --prod --include-file-storage \
     --path /tmp/effects-library.full.zip
   bun scripts/seed-preview-effects.mjs --slim \
     /tmp/effects-library.full.zip convex/seed/effects-library.zip
   ```

   Inspect the slim archive before committing it. It must contain the effects
   tables and `_storage` thumbnails, and must not contain scenes, sessions,
   reports, or thumbnail job tables.

If neither `CONVEX_PROD_DEPLOY_KEY` nor `convex/seed/effects-library.zip` is
available, preview builds log a warning and skip data seeding rather than
importing an incorrect or empty library. Set
`CONVEX_SKIP_PREVIEW_EFFECT_SEED=true` only for intentionally empty preview
backends.

See [Convex's Vercel preview setup](https://docs.convex.dev/production/hosting/vercel#preview-deployments).

### Shader thumbnails

Shader previews are generated asynchronously in the Convex backend. Each
deployment requires `EFFECT_THUMBNAILS_ENABLED=true`; setting it only in Vercel
does not enable generation. Saving while the flag is unset does not enqueue a
thumbnail, and enabling it later does not automatically process existing effects.

To activate or repair generation in the intended Convex deployment:

1. Run the internal `thumbnailDiagnostics:probe` action with
   `{ "effects": true, "freshCache": true }`. It must successfully render the
   fixtures using the deployed Linux ARM64 runtime before enabling jobs. This
   check does not retain images unless `retainImages` is explicitly requested.
2. Set `EFFECT_THUMBNAILS_ENABLED=true` in that Convex deployment.
3. Run internal `thumbnails:backfill` with `{}`. Repeat with
   `{ "cursor": "<returned cursor>" }` until `done: true`. This requests images
   for existing shaders' latest saved versions and missing images of their exact
   public releases. Generation finishes separately.
4. If jobs previously failed, first repair the cause reported by the diagnostic
   probe or `effect_thumbnail_failed` logs, then repeat the backfill with
   `{ "retryFailed": true }` (and the returned cursor on subsequent pages).
   This resets exhausted attempts without restarting ready or active jobs.

Public-release repair has a separate job slot from latest-draft rendering and
shares the same two-worker limit. Existing exact-version images are reused;
private draft images never replace a public release. Verify the public library
and DM workshop after jobs finish; backfill completion alone does not confirm
rendering succeeded.

Deployment adds an optional job target and index without rewriting existing rows.
After published-target jobs exist, rollback must retain this additive schema and
target-aware reads; old code assumes one job per effect. Disable generation to
pause jobs and roll forward with a fix instead of redeploying that old code.

### Scene summaries

The library reads one small `sceneSummaries` row per scene instead of the whole
scene. After first deploying it, run this once per Convex deployment:

`bunx convex run scenes:backfillSummaries '{}' --prod`

It continues by itself and logs `Every scene has a summary.` when done. Until then,
libraries are correct but read whole scenes. If it stops halfway, run it again.

- **Off:** clear the `sceneSummaryMarks` table in the Convex dashboard. **On again:** run the command.
- **Rolling back** to a version without summaries needs no preparation. After rolling
  forward, run the command again. Libraries are correct without it, except that library
  pictures added in between are missing until then, so those cards load the full map.
- **After editing scenes by hand** or importing them, run the command again. After deleting
  a scene by hand, also delete its `sceneSummaries` row, or the library keeps showing it.

### Saving token moves separately

With `SPLIT_TOKEN_MOVES=true` in a Convex deployment, token moves are stored next
to the scene (`tokenMoves`), so a move no longer sends the whole scene to everyone
at the table. A job writes them into the scene after 5 minutes. Without the
variable, every move is written into the scene directly.

It can be switched on and off at any time, also during a game. To deploy a version
without `tokenMoves` after it was on, first remove the variable and wait 5 minutes.
Otherwise that version shows tokens where they were up to 5 minutes earlier.

## Project Structure

```
src/
├── components/          # React components
│   ├── organisms/LightingLayer/index.tsx    # Main lighting system component
│   └── ...
├── hooks/              # Custom React hooks
├── stores/             # Zustand state stores
├── types/              # TypeScript type definitions
├── utils/              # Utility functions
└── lib/                # Library configurations
```

## Development

### Key Components

- **LightingLayer**: Core component handling Pixi.js rendering and lighting calculations
- **State Management**: Zustand stores for lights, scenes, and application state
- **Performance**: Optimized rendering with Pixi.js for smooth 60fps performance

### Lighting System Architecture

The lighting system uses a multi-layered approach:

1. **Base Layer**: Map image
2. **Darkness Layer**: Full-screen fog overlay
3. **Light Masks**: Individual light shapes that cut through the darkness
4. **Composite**: Final rendered output combining all layers

## Contributing

1. Fork the repository
2. Create a feature branch (`git checkout -b feature/amazing-feature`)
3. Commit your changes (`git commit -m 'Add amazing feature'`)
4. Push to the branch (`git push origin feature/amazing-feature`)
5. Open a Pull Request
