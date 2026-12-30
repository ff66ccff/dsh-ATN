import test from 'node:test'
import assert from 'node:assert/strict'
import { WorkspaceLeases } from '../../../../src/mesh/kernel/workspace-leases.ts'

test('inherit enforces exclusive normalized glob sets, expiry, containment and all-or-none acquisition', () => {
  let time = 1
  const work = new WorkspaceLeases({ repo: process.cwd(), now: () => time, ttlMs: 10 })
  assert.equal(work.createWorkspace('a', 'inherit').cwd, process.cwd())
  work.createWorkspace('b', 'inherit')
  assert.throws(() => work.authorizeWrite('a', 'src/a.ts'))
  work.acquire('a', ['src/**/*.ts', 'docs/readme.md'])
  assert.equal(work.authorizeWrite('a', 'src/nested/file.ts'), true)
  for (const path of ['src/../outside', '../src/a.ts', 'src/.git/config.ts', 'src/a.ts:stream', 'src/a.js',
    '/src/a.ts', 'C:\\src\\a.ts', 'src/con.ts', 'src/x./a.ts']) {
    assert.throws(() => work.authorizeWrite('a', path))
  }
  assert.throws(() => work.authorizeWrite('b', 'src/a.ts'))
  assert.throws(() => work.acquire('b', ['unique', 'SRC\\nested\\**']), /conflict/)
  assert.throws(() => work.authorizeWrite('b', 'unique'))
  assert.throws(() => work.acquire('b', ['docs']), /conflict/)
  time = 9
  work.renew('a')
  time = 11
  assert.equal(work.authorizeWrite('a', 'src/test.ts'), true)
  time = 19
  assert.throws(() => work.authorizeWrite('a', 'src/test.ts'))
  work.acquire('b', ['src/**'])
  assert.equal(work.authorizeWrite('b', 'src/test.ts'), true)
  assert.throws(() => work.renew('a'))
})

test('Git runner gets separate arguments and unsafe workspace IDs never reach git', () => {
  const calls: string[][] = []
  const work = new WorkspaceLeases({ repo: process.cwd(), directory: process.cwd(), git: (_, args) => {
    calls.push([...args])
    return 'a'.repeat(40)
  } })
  assert.throws(() => work.createWorkspace('../x', 'share'))
  assert.throws(() => work.createWorkspace('--help', 'branch'))
  assert.equal(calls.length, 0)
  work.createWorkspace('worker', 'share')
  assert.ok(calls.some(args => args[0] === 'worktree' && args[1] === 'add' && args.includes('--detach')))
})
