// Run from a trusted checkout. Only Vercel checks out the requested PR.
import { execFileSync } from 'node:child_process'
import { pathToFileURL } from 'node:url'

const name = 'lighting-vtt'
const repo = 'HitBox38/' + name
const slug = 'hitbox38s-projects'
const releaseBranches = ['main', 'pre-prod']

function getPR(number) {
  return JSON.parse(execFileSync('gh', [
    'pr', 'view', number, '--repo', repo, '--json',
    'state,isDraft,isCrossRepository,headRefName,headRefOid,mergeable,statusCheckRollup',
  ], { encoding: 'utf8' }))
}

async function vercel(path, query, body) {
  const token = process.env.VERCEL_TOKEN
  if (!token) throw new Error('Set VERCEL_TOKEN for this process to inspect or create previews.')
  const url = new URL(path, 'https://api.vercel.com')
  url.search = new URLSearchParams({ slug, ...query }).toString()
  const res = await fetch(url, {
    method: body ? 'POST' : 'GET',
    headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    redirect: 'error',
  })
  if (!res.ok) {
    const retry = res.headers.get('retry-after')
    const detail = await res.json().catch(() => ({}))
    throw new Error('Vercel HTTP ' + res.status + ' ' + (detail.error?.message || res.statusText)
      + (retry ? ' (Retry-After: ' + retry + ')' : ''))
  }
  return res.json()
}

function requireReady(pr) {
  if (pr.state !== 'OPEN' || pr.isDraft || pr.isCrossRepository || !pr.headRefName ||
      releaseBranches.includes(pr.headRefName) || !['MERGEABLE', 'UNKNOWN'].includes(pr.mergeable)) {
    throw new Error('Requires an open, ready, mergeable PR from a local feature branch.')
  }
  if (pr.mergeable === 'UNKNOWN') {
    throw new Error('GitHub is still computing mergeability. Retry shortly.')
  }
  // The Vercel status is the output of this request. A previous failed preview
  // must not block a retry. Require at least one successful Actions check.
  const runs = pr.statusCheckRollup.filter(c => c.__typename === 'CheckRun')
  const legacy = pr.statusCheckRollup.filter(c => c.__typename === 'StatusContext' && c.context !== 'Vercel')
  if (!runs.some(c => c.conclusion === 'SUCCESS') ||
      runs.some(c => !['SUCCESS', 'SKIPPED', 'NEUTRAL'].includes(c.conclusion)) ||
      legacy.some(c => c.state !== 'SUCCESS')) {
    throw new Error('Wait for passing CI before requesting QA.')
  }
}

export async function preview(args, readPR = getPR, api = vercel) {
  const [number, flag, approved] = args
  if (!/^[1-9]\d*$/.test(number) || !(args.length === 1 ||
      (args.length === 3 && flag === '--deploy' && /^[0-9a-f]{40}$/.test(approved)))) {
    throw new Error('Usage: node scripts/qa-preview.mjs PR [--deploy FULL_SHA]')
  }
  const pr = readPR(number)
  const ref = pr.headRefName
  const sha = pr.headRefOid
  if (approved && approved !== sha) throw new Error('Head changed. Review the new SHA first.')
  requireReady(pr)
  const project = await api('/v9/projects/' + name)
  const link = project.link
  if (link?.type !== 'github' || link.org?.toLowerCase() !== 'hitbox38' ||
      link.repo !== name || !link.repoId || !project.id || link.productionBranch === ref) {
    throw new Error('Unexpected Vercel project link or production branch.')
  }
  const { deployments } = await api('/v7/deployments', { projectId: project.id, branch: ref, sha })
  const existing = deployments.find(d => !d.target && !d.customEnvironmentId &&
    d.meta?.githubCommitSha === sha && d.meta?.githubCommitRef === ref &&
    !['ERROR', 'CANCELED'].includes(d.readyState || d.state))
  if (existing) return existing.url || existing.uid || existing.id
  if (!approved) return 'Ready for QA. To deploy this commit: node scripts/qa-preview.mjs ' + number + ' --deploy ' + sha
  const current = readPR(number)
  if (current.headRefOid !== sha || current.headRefName !== ref) {
    throw new Error('PR changed during preflight. Recheck before deploying.')
  }
  requireReady(current)
  // Omitting target requests a preview. Never inherit a previous production target.
  const deployment = await api('/v13/deployments', {}, {
    name, project: project.id, gitSource: { type: 'github', repoId: link.repoId, ref, sha },
  })
  return deployment.url || deployment.id
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    console.log(await preview(process.argv.slice(2)))
  } catch (error) {
    console.error(error.message)
    process.exitCode = 1
  }
}
