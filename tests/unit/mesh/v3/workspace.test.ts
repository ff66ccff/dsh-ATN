import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import {
  existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync,
} from 'node:fs'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'
import {
  applyControlledEdit, commitReviewedIntegration, computeMergeCandidate, createCandidateWorktree,
  disposeCandidateWorktree, resourcesOverlap, runFrozenChecks,
  type CandidateOptions, type CandidateWorktree, type LeaseProbe,
} from '../../../../src/mesh/v3/workspace.ts'

test('write resources include directory boundaries, Windows aliases, glob prefixes and both rename ends', () => {
  const rename = { from: 'old/a', to: 'new/b' }
  for (const [left, right] of [
    ['SRC\\A.ts', 'src/a.ts'], ['C:\\work\\src', 'c:/WORK/Src/a.ts'],
    ['/repo/src/lib', '/repo/src'], ['src', 'src/test'], ['src/**/a.ts', 'src/b.ts'],
    ['a/[xy]/*', 'a/z'], ['*.ts', 'other/name'], [rename, 'old'], ['new/b', rename],
  ] as const) {
    for (const [a, b] of [[left, right], [right, left]]) {
      assert.equal(resourcesOverlap({ writes: [a] }, { writes: [b] }), true)
    }
  }
  assert.equal(resourcesOverlap({ writes: ['src', 'C:/a'] }, { writes: ['src2', 'D:/a'] }), false)
  assert.equal(resourcesOverlap({ writes: ['a'], logical: ['api'] }, { writes: ['b'], logical: ['api'] }), true)
  assert.equal(resourcesOverlap({ writes: [], logical: ['a'] }, { writes: [], logical: ['b'] }), false)
  for (const unsafe of ['../a', 'x\\..\\a', 'C:foo', 'a/.git/config', 'a:stream', 'x//a', 'x./a', 'NUL']) {
    assert.throws(() => resourcesOverlap({ writes: [{ from: 'a', to: unsafe }] }, { writes: ['a'] }), /unsafe/)
  }
})

function git(cwd: string, ...args: string[]) {
  return execFileSync('git', ['-c', 'core.hooksPath=/dev/null', ...args], {
    cwd, encoding: 'utf8', windowsHide: true, stdio: 'pipe',
  }).trimEnd()
}

function fixture(t: TestContext) {
  const dir = mkdtempSync(join(process.cwd(), '.d4-git-'))
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 4 }))
  const repo = join(dir, 'repo')
  mkdirSync(repo)
  const run = (...args: string[]) => git(repo, ...args)
  run('init', '-q', '-b', 'main')
  run('config', 'user.name', 'Fixture')
  run('config', 'user.email', 'fixture@example.invalid')
  run('config', 'core.autocrlf', 'false')
  run('config', 'commit.gpgSign', 'false')
  mkdirSync(join(repo, 'src'))
  for (const name of ['src/a', 'src/b', 'check']) writeFileSync(join(repo, name), 'before\n')
  run('add', '.')
  run('commit', '-qm', 'base')
  const base = run('rev-parse', 'HEAD')
  const blob = run('rev-parse', 'HEAD:src/a')
  const probes: LeaseProbe[] = []
  const options: CandidateOptions = {
    repo, directory: dir, runId: 'run-1', epoch: 2, workRev: 3, fence: 4,
    targets: { a: 'src/a', b: 'src/b' },
    verifyLease: probe => { probes.push(probe); return true },
    checks: {
      version: 'v1', files: ['check'],
      verify: root => readFileSync(join(root, 'check'), 'utf8') === 'before\n',
    },
  }
  const create = (extra: Partial<CandidateOptions> = {}) => createCandidateWorktree({ ...options, ...extra })
  const edit = (w: CandidateWorktree, target = 'a', text = 'after', baseObject = blob) =>
    applyControlledEdit(w, { type: 'edit', target, baseObject, start: 0, end: 6, text })
  function advance(w: CandidateWorktree, file = 'src/b') {
    writeFileSync(join(repo, file), 'other\n')
    run('commit', '-qam', 'concurrent')
    const other = run('rev-parse', 'HEAD')
    run('update-ref', w.integrationRef, other, base)
    return other
  }
  return { repo, run, create, edit, advance, probes, options, base, blob }
}

test('flag-like refs and ids, absolute targets, traversal and verifier aliases fail before worktree add', t => {
  const f = fixture(t)
  for (const extra of [
    { base: '--help' }, { base: '-b' }, { runId: '--force' }, { runId: '../x' },
    ...['../escape', 'src/../check', 'C:\\work\\a', '/src/a', '.git/index', 'CHECK', 'check/a', '*.ts']
      .map(a => ({ targets: { a } })),
  ]) assert.throws(() => f.create(extra), /unsafe|frozen/)
  assert.equal(f.run('worktree', 'list', '--porcelain').split('worktree ').length, 2)
  assert.equal(f.run('for-each-ref', 'refs/mesh-v3'), '')
})

test('every write rechecks the live lease with the real root and refuses revocation or blob drift', t => {
  const f = fixture(t)
  let allowed = true
  const w = f.create({ verifyLease: p => { f.probes.push(p); return allowed } })
  assert.throws(() => f.edit(w, '../check'), /target/)
  assert.throws(() => f.edit(w, 'a', 'changed', '0'.repeat(f.blob.length)), /baseline/)
  assert.throws(() => applyControlledEdit(w, {
    type: 'edit', target: 'a', baseObject: f.blob, start: 3, end: 100, text: '',
  }), /range/)
  f.edit(w)
  assert.deepEqual(f.probes.at(-1), {
    runId: 'run-1', epoch: 2, workRev: 3, root: w.root, fence: 4, target: 'src/a',
  })
  assert.throws(() => f.edit(w), /baseline/)
  allowed = false
  assert.throws(() => f.edit(w, 'b'), /lease/)
  assert.equal(f.probes.at(-1)?.target, 'src/b')
  assert.equal(readFileSync(join(w.root, 'src/b'), 'utf8'), 'before\n')
  writeFileSync(join(w.root, 'src/b'), 'external\n')
  allowed = true
  assert.throws(() => f.edit(w, 'b'), /baseline|dirty/)
  assert.equal(readFileSync(join(w.root, 'src/b'), 'utf8'), 'external\n')
  assert.throws(() => disposeCandidateWorktree(w), /dirty|unmerged/)
  assert.ok(existsSync(w.root))
})

test('a changed working file during lease validation and external hard links cannot redirect a write', t => {
  const f = fixture(t)
  const w = f.create({ verifyLease: p => {
    writeFileSync(join(p.root, p.target), 'drift\n')
    return true
  } })
  assert.throws(() => f.edit(w), /baseline|dirty/)
  assert.equal(readFileSync(join(w.root, 'src/a'), 'utf8'), 'drift\n')
  const linked = f.create()
  linkSync(join(linked.root, 'src/a'), join(f.repo, 'other'))
  assert.throws(() => f.edit(linked), /unsafe/)
  assert.equal(readFileSync(join(f.repo, 'other'), 'utf8'), 'before\n')
})

test('joint checks see the merged snapshot in isolation, bind all review fields and advance only the run ref', t => {
  const f = fixture(t)
  let isolated = ''
  const w = f.create({ checks: { ...f.options.checks, verify(root) {
    isolated = root
    return !existsSync(join(root, '.git')) && readFileSync(join(root, 'src/a'), 'utf8') === 'after\n' &&
      readFileSync(join(root, 'src/b'), 'utf8') === 'other\n'
  } } })
  assert.equal(w.integrationRef, 'refs/mesh-v3/run-1/integration')
  assert.equal(f.run('rev-parse', w.integrationRef), f.base)
  assert.notEqual(w.root, f.repo)
  f.edit(w)
  const target = f.advance(w)
  const review = computeMergeCandidate(w)
  assert.equal(review.target, target)
  assert.deepEqual(review.paths, ['src/a'])
  assert.throws(() => commitReviewedIntegration(w, review), /unchecked/)
  runFrozenChecks(w, review)
  assert.notEqual(isolated, w.root)
  assert.ok(isolated && !existsSync(isolated))
  for (const key of ['base', 'head', 'target', 'tree', 'paths', 'fence', 'epoch', 'checksVersion']) {
    assert.throws(() => commitReviewedIntegration(w, { ...review, [key]: 'tampered' }), /stale/)
  }
  const merged = commitReviewedIntegration(w, { ...review })
  assert.equal(f.run('rev-parse', w.integrationRef), merged)
  assert.equal(f.run('rev-parse', merged + '^{tree}'), review.tree)
  assert.equal(f.run('rev-parse', 'main'), target)
  assert.equal(f.run('show', merged + ':src/a'), 'after')
  assert.equal(f.run('show', merged + ':src/b'), 'other')
  assert.equal(f.run('status', '--porcelain'), '')
  disposeCandidateWorktree(w)
  assert.ok(!existsSync(w.root))
})

test('failed and unavailable verifiers cannot publish or destroy an unmerged clean candidate', t => {
  const f = fixture(t)
  let fail = true
  const w = f.create({ checks: { ...f.options.checks, verify() {
    if (fail) return false
    throw new Error('offline')
  } } })
  f.edit(w)
  const review = computeMergeCandidate(w)
  assert.throws(() => runFrozenChecks(w, review), /failed-check/)
  fail = false
  assert.throws(() => runFrozenChecks(w, review), /check-unavailable/)
  assert.throws(() => commitReviewedIntegration(w, review), /unchecked/)
  assert.throws(() => disposeCandidateWorktree(w), /unmerged/)
  assert.ok(existsSync(w.root))
})

test('unauthorized rename endpoints and changed frozen verifier are rejected even after a Git commit', t => {
  const f = fixture(t)
  const w = f.create()
  git(w.root, 'mv', 'src/a', 'outside')
  git(w.root, 'commit', '-qm', 'rename')
  assert.throws(() => computeMergeCandidate(w), /target|unauthorized/)
  const v = f.create()
  writeFileSync(join(v.root, 'check'), 'changed')
  git(v.root, 'commit', '-qam', 'changed verifier')
  assert.throws(() => computeMergeCandidate(v), /frozen|unauthorized/)
  assert.throws(() => runFrozenChecks(v), /frozen|unauthorized/)
})

test('conflicting joint tree preserves the candidate and the current target', t => {
  const f = fixture(t)
  const w = f.create()
  f.edit(w)
  const other = f.advance(w, 'src/a')
  assert.throws(() => computeMergeCandidate(w), /merge-conflict/)
  assert.equal(f.run('rev-parse', w.integrationRef), other)
  assert.throws(() => disposeCandidateWorktree(w), /unmerged/)
  assert.ok(existsSync(w.root))
})

test('target drift after approval invalidates even a cleanly mergeable review', t => {
  const f = fixture(t)
  const w = f.create()
  f.edit(w)
  const review = computeMergeCandidate(w)
  runFrozenChecks(w, review)
  const other = f.advance(w)
  assert.throws(() => commitReviewedIntegration(w, review), /stale/)
  assert.equal(f.run('rev-parse', w.integrationRef), other)
  assert.throws(() => disposeCandidateWorktree(w), /unmerged/)
})

test('last-moment lease revocation and a real update-ref CAS race both block publication', t => {
  const f = fixture(t)
  let action = 'edit'
  let other = ''
  const w: CandidateWorktree = f.create({ verifyLease() {
    if (action === 'race') {
      action = 'done'
      other = f.advance(w)
    }
    return action !== 'deny'
  } })
  f.edit(w)
  const review = computeMergeCandidate(w)
  runFrozenChecks(w, review)
  action = 'deny'
  assert.throws(() => commitReviewedIntegration(w, review), /lease/)
  assert.equal(f.run('rev-parse', w.integrationRef), f.base)
  action = 'race'
  assert.throws(() => commitReviewedIntegration(w, review), /stale|cas/)
  assert.equal(f.run('rev-parse', w.integrationRef), other)
  assert.ok(existsSync(w.root))
})

test('directory markers overlap descendants', () => {
  assert.equal(resourcesOverlap({ writes: ['src/'] }, { writes: ['src\\nested\\a'] }), true)
})

test('a missing declared verifier cannot grant approval', t => {
  const f = fixture(t)
  const w = f.create({ checks: { version: 'v1', files: ['absent'], verify: () => true } })
  f.edit(w)
  const review = computeMergeCandidate(w)
  assert.throws(() => runFrozenChecks(w, review), /check-unavailable/)
  assert.throws(() => commitReviewedIntegration(w, review), /unchecked/)
})

test('the final gate cannot leave dirty edits behind an otherwise valid approval', t => {
  const f = fixture(t)
  let drift = false
  const w = f.create({ verifyLease: probe => {
    if (drift) writeFileSync(join(probe.root, 'src/b'), 'dirty\n')
    return true
  } })
  f.edit(w)
  const review = computeMergeCandidate(w)
  runFrozenChecks(w, review)
  drift = true
  assert.throws(() => commitReviewedIntegration(w, review), /dirty|stale/)
  assert.equal(f.run('rev-parse', w.integrationRef), f.base)
  assert.throws(() => disposeCandidateWorktree(w), /dirty/)
})
