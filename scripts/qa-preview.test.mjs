import assert from 'node:assert/strict'
import { test } from 'node:test'
import { preview } from './qa-preview.mjs'

const sha = 'a'.repeat(40)
const ref = 'feature/board'
const pr = {
  state: 'OPEN', isCrossRepository: false, isDraft: false, mergeable: 'MERGEABLE',
  headRefName: ref, headRefOid: sha,
  statusCheckRollup: [{ __typename: 'CheckRun', conclusion: 'SUCCESS' }],
}
const args = ['42', '--deploy', sha]

function fixture(deployments = []) {
  const posts = []
  const api = async (path, query, body) => {
    if (path.startsWith('/v9/projects/')) return {
      id: 'project', link: { org: 'HitBox38', type: 'github', repo: 'lighting-vtt', repoId: 123, productionBranch: 'main' },
    }
    if (path === '/v7/deployments') {
      assert.deepEqual(query, { projectId: 'project', branch: ref, sha })
      return { deployments }
    }
    assert.equal(path, '/v13/deployments')
    posts.push(body)
    return { url: 'test.invalid' }
  }
  return { api, posts }
}

test('inspection is read-only and approval pins one preview to the reviewed SHA', async () => {
  const { api, posts } = fixture()
  assert.match(await preview(['42'], () => pr, api), /Ready for QA/)
  assert.equal(posts.length, 0)
  await preview(args, () => pr, api)
  assert.deepEqual(posts, [{
    name: 'lighting-vtt', project: 'project',
    gitSource: { type: 'github', repoId: 123, ref, sha },
  }])
})

test('reuse existing deployments and never retry an active build', async () => {
  for (const state of ['READY', 'QUEUED', 'BUILDING', 'INITIALIZING']) {
    const { api, posts } = fixture([{ url: 'existing.invalid', state,
      meta: { githubCommitRef: ref, githubCommitSha: sha } }])
    assert.equal(await preview(args, () => pr, api), 'existing.invalid')
    assert.equal(posts.length, 0)
  }
})

test('reject unsafe or stale requests before deploying', async () => {
  const { api, posts } = fixture()
  for (const change of [
    { isDraft: true }, { isCrossRepository: true }, { state: 'MERGED' },
    { headRefName: 'main' }, { headRefName: 'pre-prod' }, { mergeable: 'CONFLICTING' },
    { headRefOid: 'b'.repeat(40) }, { statusCheckRollup: [] },
    { statusCheckRollup: [{ __typename: 'CheckRun', conclusion: 'FAILURE' }] },
  ]) await assert.rejects(preview(args, () => ({ ...pr, ...change }), api))
  let reads = 0
  await assert.rejects(preview(args, () => ++reads === 1 ? pr : { ...pr, isDraft: true }, api))
  assert.equal(posts.length, 0)
})

test('tell the caller to retry when GitHub is computing mergeability', async () => {
  const { api, posts } = fixture()
  await assert.rejects(preview(args, () => ({ ...pr, mergeable: 'UNKNOWN' }), api), /Retry shortly/)
  assert.equal(posts.length, 0)
})

test('gate on legacy CI too, including changes during preflight, but allow a Vercel retry', async () => {
  const { api, posts } = fixture()
  const withStatus = (context, state) => ({
    ...pr, statusCheckRollup: [...pr.statusCheckRollup, { __typename: 'StatusContext', context, state }],
  })
  for (const state of ['FAILURE', 'PENDING', 'ERROR']) {
    await assert.rejects(preview(args, () => withStatus('React Doctor', state), api), /passing CI/)
  }
  let reads = 0
  await assert.rejects(preview(args, () => ++reads === 1 ? pr : withStatus('lint', 'PENDING'), api), /passing CI/)
  assert.equal(posts.length, 0)
  await preview(args, () => withStatus('Vercel', 'FAILURE'), api)
  assert.equal(posts.length, 1)
})

test('an ineligible PR never receives a retry hint for unknown mergeability', async () => {
  const { api, posts } = fixture()
  for (const change of [
    { state: 'CLOSED' }, { state: 'MERGED' }, { isDraft: true },
    { isCrossRepository: true }, { headRefName: 'main' }, { headRefName: 'pre-prod' },
  ]) {
    const ineligible = { ...pr, mergeable: 'UNKNOWN', ...change }
    await assert.rejects(preview(args, () => ineligible, api), /Requires an open/)
  }
  assert.equal(posts.length, 0)
})

test('report a stale SHA or changed branch before asking the caller to wait for CI', async () => {
  const { api, posts } = fixture()
  const pending = { ...pr, statusCheckRollup: [{ __typename: 'CheckRun', conclusion: null }] }
  const changed = { ...pending, headRefOid: 'b'.repeat(40) }
  await assert.rejects(preview(args, () => changed, api), /Head changed/)
  for (const current of [changed, { ...pending, headRefName: 'feature/new' }]) {
    let reads = 0
    await assert.rejects(preview(args, () => ++reads === 1 ? pr : current, api), /PR changed during preflight/)
  }
  assert.equal(posts.length, 0)
})
