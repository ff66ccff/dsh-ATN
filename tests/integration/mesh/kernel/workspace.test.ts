import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync, mkdirSync, readFileSync, symlinkSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { WorkspaceLeases } from '../../../../src/mesh/kernel/workspace-leases.ts'

function git(cwd: string, ...args: string[]) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', windowsHide: true, stdio: 'pipe' }).trim()
}
function commit(cwd: string, file: string, text: string) {
  writeFileSync(join(cwd, file), text)
  git(cwd, 'add', '--', file)
  git(cwd, 'commit', '-qm', 'fixture')
  return git(cwd, 'rev-parse', 'HEAD')
}

test('real linked trees isolate indexes, deny escapes, preserve conflicts and integrate only pinned reviews', t => {
  const dir = mkdtempSync(join(import.meta.dirname, 'git fixture '))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const repo = join(dir, 'source')
  mkdirSync(repo)
  git(repo, 'init', '-q', '-b', 'main')
  git(repo, 'config', 'user.email', 'fixture@example.invalid')
  git(repo, 'config', 'user.name', 'fixture')
  const base = commit(repo, 'file', 'base\n')
  const work = new WorkspaceLeases({ repo, directory: join(dir, 'trees') })
  const a = work.createWorkspace('a', 'share')
  const b = work.createWorkspace('b', 'branch')
  assert.equal(git(a.cwd, 'branch', '--show-current'), '')
  assert.equal(git(b.cwd, 'branch', '--show-current'), b.branch)
  assert.equal(git(b.cwd, 'rev-parse', 'HEAD'), base)
  work.acquire('a', ['file', 'jump/**'])
  assert.throws(() => work.acquire('b', ['file']), /conflict/)
  symlinkSync(repo, join(a.cwd, 'jump'), 'junction')
  assert.throws(() => work.authorizeWrite('a', 'jump/file'))
  rmSync(join(a.cwd, 'jump'), { recursive: true })
  const head = commit(a.cwd, 'file', 'one\n')
  const review = work.inspectDiff('a')
  assert.deepEqual(review.paths, ['file'])
  assert.equal(review.base, base)
  assert.equal(review.head, head)
  assert.equal(work.detectMergeConflicts('a'), false)
  writeFileSync(join(a.cwd, 'untracked'), 'pending')
  assert.throws(() => work.mergeReviewed('a', review))
  assert.throws(() => work.disposeWorkspace('a'))
  rmSync(join(a.cwd, 'untracked'))
  assert.throws(() => work.mergeReviewed('a', { ...review, head: base }))
  const merged = work.mergeReviewed('a', review)
  assert.equal(git(repo, 'show', merged + ':file'), 'one')
  assert.equal(git(repo, 'rev-parse', work.integrationRef), merged)
  assert.equal(git(repo, 'rev-parse', 'HEAD'), base)
  assert.equal(readFileSync(join(repo, 'file'), 'utf8'), 'base\n')
  work.disposeWorkspace('a')
  assert.equal(existsSync(a.cwd), false)
  work.acquire('b', ['file'])
  commit(b.cwd, 'file', 'two\n')
  assert.equal(work.detectMergeConflicts('b'), true)
  assert.throws(() => work.mergeReviewed('b', work.inspectDiff('b')), /conflict/)
  assert.throws(() => work.disposeWorkspace('b'))
  assert.equal(existsSync(b.cwd), true)
  assert.equal(git(repo, 'rev-parse', work.integrationRef), merged)

  const c = work.createWorkspace('c', 'branch')
  work.acquire('c', ['other'])
  commit(c.cwd, 'other', 'ok\n')
  const old = work.inspectDiff('c')
  commit(c.cwd, 'other', 'new\n')
  assert.throws(() => work.mergeReviewed('c', old))
  const next = work.mergeReviewed('c', work.inspectDiff('c'))
  assert.equal(git(repo, 'show', next + ':other'), 'new')
  assert.equal(git(repo, 'show', next + ':file'), 'one')
  work.disposeWorkspace('c')
})
