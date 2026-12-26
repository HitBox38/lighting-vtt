# QA previews

Vercel builds main and pre-prod automatically. Regular PR checks still run on PR updates. Feature pushes skip automatic deployments, including draft pushes. Branches created before this change need to pick up the new vercel.json first.

## Request one preview

Use a trusted checkout with Node.js, authenticated GitHub CLI and a local VERCEL_TOKEN for the team. No repository secret or local build is needed. Run the first command with the PR number.

    node scripts/qa-preview.mjs 42

The command returns an existing preview, or prints a second command with the full reviewed commit SHA. Run the printed command only when ready for QA. It refuses drafts, forks, conflicts, stale approvals and incomplete or failed CI. The Vercel Git integration builds the selected GitHub commit with preview settings and its usual Convex backend. No local files are uploaded.

After a new push, request the new SHA explicitly. If Vercel reports a quota limit, stop and give release builds priority when capacity returns. To run the helper tests offline, use node --test scripts/qa-preview.test.mjs.

## Cleanup

Keep active PR branches, stack bases, release environments and custom aliases. A local dashboard job reconciles merged previews outside this repository. Never put account-level cleanup credentials in a PR workflow.
