/** Single-writer executor for a trusted local repository. D5 owns lease issuance and draining. */
import { execFileSync } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import {
  existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync,
} from 'node:fs'
import { join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'

type Resource = string | { from: string, to: string }
export interface Resources {
  writes: readonly Resource[]
  logical?: readonly string[]
}

function segments(path: string, patterns: boolean) {
  const parts = path.split('/')
  for (const part of parts) {
    if (!part || part.normalize('NFKC') !== part || /[. ]$|[\x00-\x1f:"<>|~]/u.test(part) ||
      /^(?:\.git|con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/i.test(part) ||
      (!patterns && /[*?[\]{}!()]/u.test(part))) throw new Error('unsafe-path')
  }
  return parts
}

function literal(path: string) {
  return segments(path.replaceAll('\\', '/'), false).join('/')
}

function prefix(path: string) {
  const normalized = path.replaceAll('\\', '/').toLowerCase()
  const root = normalized.match(/^(?:[a-z]:)?\//)?.[0] ?? ''
  const tail = normalized.slice(root.length)
  if (root && !tail) return root
  const parts = segments(tail.replace(/\/$/, ''), true)
  const glob = parts.findIndex(part => /[*?[\]{}!()]/u.test(part))
  return root + parts.slice(0, glob < 0 ? parts.length : glob).map(p => p + '/').join('')
}

function prefixes(set: Resources) {
  return set.writes.flatMap(entry => typeof entry === 'string'
    ? [prefix(entry)] : [prefix(entry.from), prefix(entry.to)])
}

export function resourcesOverlap(a: Resources, b: Resources): boolean {
  // Normalize both entire sets first, including the destination of every rename.
  const left = prefixes(a)
  const right = prefixes(b)
  const logical = new Set(a.logical)
  return left.some(x => right.some(y => x.startsWith(y) || y.startsWith(x))) ||
    !!b.logical?.some(key => logical.has(key))
}

interface Lease {
  runId: string
  epoch: number
  workRev: number
  fence: number
}
export interface LeaseProbe extends Lease {
  root: string
  target: string
}
export interface CandidateOptions extends Lease {
  repo: string
  directory: string
  base?: string
  targets: Readonly<Record<string, string>>
  /** Synchronous final gate in the host's serialized writer. */
  verifyLease(probe: LeaseProbe): boolean
  checks: {
    version: string
    files: readonly string[]
    /** Host-owned verifier. No shell, executable or arguments are accepted from a candidate. */
    verify(root: string): boolean
  }
}
export interface CandidateWorktree extends Readonly<Lease> {
  readonly repoKey: string
  readonly root: string
  readonly base: string
  readonly integrationRef: string
}
export interface MergeCandidate {
  base: string
  head: string
  target: string
  tree: string
  paths: readonly string[]
  fence: number
  epoch: number
  checksVersion: string
}
export type ControlledEdit = Extract<import('./contracts.ts').DriverCandidate, { type: 'edit' }>

interface State {
  repo: string
  directory: string
  targets: Map<string, string>
  checks: CandidateOptions['checks']
  verifyLease: CandidateOptions['verifyLease']
  head: string
  checked?: MergeCandidate
  merged?: string
}
const live = new WeakMap<CandidateWorktree, State>()

function git(cwd: string, args: string[], index?: string) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^GIT_/i.test(name)))
  env.GIT_LITERAL_PATHSPECS = '1'
  env.GIT_NO_REPLACE_OBJECTS = '1'
  if (index) env.GIT_INDEX_FILE = index
  try {
    return execFileSync('git', [
      '-c', 'core.hooksPath=/dev/null', '-c', 'core.autocrlf=false', '-c', 'commit.gpgSign=false',
      '-c', 'user.name=Mesh', '-c', 'user.email=mesh@example.invalid', ...args,
    ], { cwd, env, windowsHide: true, encoding: 'utf8', stdio: 'pipe', timeout: 60000, maxBuffer: 16 << 20 }).trimEnd()
  } catch (error) {
    const status = (error as { status?: number }).status
    if (args[0] === 'merge-tree' && status === 1) throw new Error('merge-conflict')
    if (args[0] === 'update-ref') throw new Error('integration-cas-failed')
    throw new Error('git-operation-failed')
  }
}

function currentTarget(repo: string, ref: string) {
  const result = git(repo, ['for-each-ref', '--format=%(refname)%00%(objectname)%00%(symref)', ref])
  if (!result) return ''
  const [name, oid, symref] = result.split('\0')
  if (name !== ref || symref || !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(oid)) throw new Error('unsafe-ref')
  return oid
}

function state(w: CandidateWorktree) {
  const s = live.get(w)
  if (!s) throw new Error('inactive-worktree')
  const [root, common, branch] = git(w.root, [
    'rev-parse', '--path-format=absolute', '--show-toplevel', '--git-common-dir', '--abbrev-ref', 'HEAD',
  ]).split(/\r?\n/)
  if (realpathSync.native(root) !== w.root || realpathSync.native(common) !== w.repoKey ||
    branch !== 'HEAD') throw new Error('unsafe-worktree')
  return s
}

function assertTarget(checks: CandidateOptions['checks'], path: string) {
  if (resourcesOverlap({ writes: checks.files }, { writes: [path] })) throw new Error('frozen-verifier')
}

export function resolveWorkspace(repo: string) {
  const repoKey = realpathSync.native(git(repo, ['rev-parse', '--path-format=absolute', '--git-common-dir']))
  const root = realpathSync.native(git(repo, ['rev-parse', '--show-toplevel']))
  if (root !== realpathSync.native(repo)) throw new Error('unsafe-workspace')
  return { repoKey, base: git(repo, ['rev-parse', '--verify', 'HEAD^{commit}']) }
}

export function createCandidateWorktree(options: CandidateOptions): CandidateWorktree {
  const { runId, epoch, workRev, fence, verifyLease, base = 'HEAD' } = options
  if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(runId) ||
    !/^[a-zA-Z0-9_][a-zA-Z0-9._/-]*$/.test(base) || base.includes('..') ||
    ![epoch, workRev, fence].every(n => Number.isSafeInteger(n) && n >= 0) ||
    !options.checks.version || typeof options.checks.verify !== 'function' || typeof verifyLease !== 'function') {
    throw new Error('unsafe-workspace')
  }
  const checks = { ...options.checks, files: options.checks.files.map(literal) }
  const targets = new Map<string, string>()
  for (const [alias, value] of Object.entries(options.targets)) {
    const path = literal(value)
    assertTarget(checks, path)
    targets.set(alias, path)
  }
  const repo = realpathSync.native(options.repo)
  const directory = realpathSync.native(options.directory)
  const repoKey = realpathSync.native(git(repo, ['rev-parse', '--path-format=absolute', '--git-common-dir']))
  const oid = git(repo, ['rev-parse', '--verify', '--end-of-options', base + '^{commit}'])
  const integrationRef = 'refs/mesh-v3/' + runId + '/integration'
  const target = currentTarget(repo, integrationRef)
  if (!target) git(repo, ['update-ref', '--no-deref', integrationRef, oid, '0'.repeat(oid.length)])
  else git(repo, ['merge-base', '--is-ancestor', oid, target])
  const path = join(directory, 'candidate-' + randomUUID())
  git(repo, ['worktree', 'add', '--detach', '--', path, oid])
  const root = realpathSync.native(path)
  const w = Object.freeze({ runId, epoch, workRev, fence, root, base: oid, repoKey, integrationRef })
  live.set(w, { repo, directory, checks, targets, verifyLease, head: oid })
  return w
}

function verify(s: State, w: CandidateWorktree, target: string) {
  const { runId, epoch, workRev, root, fence } = w
  if (s.verifyLease({ runId, epoch, workRev, root, fence, target }) !== true) throw new Error('lease-denied')
}

function requireClean(root: string) {
  if (git(root, ['status', '--porcelain=v1', '--untracked-files=all', '--ignored'])) throw new Error('dirty-worktree')
}

function baseline(root: string, path: string, expected: string) {
  let file = root
  for (const component of path.split('/')) {
    file = join(file, component)
    const stat = lstatSync(file, { throwIfNoEntry: false })
    if (!stat || stat.isSymbolicLink() || (stat.isDirectory() ? existsSync(join(file, '.git')) :
      !stat.isFile() || stat.nlink !== 1)) throw new Error('unsafe-path')
  }
  if (realpathSync.native(file) !== file) throw new Error('unsafe-path')
  const bytes = readFileSync(file)
  const hash = createHash(expected.length === 64 ? 'sha256' : 'sha1')
    .update('blob ' + bytes.length + '\0').update(bytes).digest('hex')
  if (hash !== expected) throw new Error('baseline-drift')
  const text = bytes.toString('utf8')
  if (text.includes('\0') || !Buffer.from(text).equals(bytes)) throw new Error('unsafe-text')
  return text
}

/** Each successful replacement snapshots only that path on detached HEAD. */
export function applyControlledEdit(w: CandidateWorktree, edit: ControlledEdit) {
  const s = state(w)
  const path = s.targets.get(edit.target)
  if (edit.type !== 'edit' || !path || s.merged) throw new Error('target-denied')
  const { start, end, text, baseObject } = edit
  const head = git(w.root, ['rev-parse', 'HEAD'])
  const entry = git(w.root, ['ls-tree', '-z', head, '--', path])
  if (head !== s.head || !/^100(644|755) blob /.test(entry) ||
    entry.slice(12) !== baseObject + '\t' + path + '\0') throw new Error('baseline-drift')
  const before = baseline(w.root, path, baseObject)
  if (![start, end].every(Number.isSafeInteger) || start < 0 || start > end || end > before.length ||
    end - start > 65536 || typeof text !== 'string' || text.length > 65536 || text.includes('\0')) {
    throw new Error('invalid-range')
  }
  const after = before.slice(0, start) + text + before.slice(end)
  if (before === after || Buffer.from(after).toString() !== after) throw new Error('invalid-range')
  requireClean(w.root)
  verify(s, w, path)
  // The callback can observe revocation or drift. Never truncate before the final byte check.
  baseline(w.root, path, baseObject)
  writeFileSync(join(w.root, path), after, { flag: 'w' })
  git(w.root, ['commit', '--only', '-m', 'Controlled mesh edit', '--', path])
  s.checked = undefined
  s.head = git(w.root, ['rev-parse', 'HEAD'])
  return s.head
}

function changed(root: string, a: string, b: string) {
  return git(root, ['diff', '--no-renames', '--name-only', '-z', a, b, '--']).split('\0').filter(Boolean)
}

function candidateHead(w: CandidateWorktree, s: State) {
  requireClean(w.root)
  const head = git(w.root, ['rev-parse', 'HEAD'])
  if (head !== s.head || s.merged) throw new Error('unauthorized-head')
  return head
}

export function computeMergeCandidate(w: CandidateWorktree): MergeCandidate {
  const s = state(w)
  const head = candidateHead(w, s)
  const target = currentTarget(s.repo, w.integrationRef)
  if (!target) throw new Error('stale-target')
  const tree = git(w.root, ['merge-tree', '--write-tree', target, head])
  const applied = changed(w.root, target, tree)
  if (!applied.length) throw new Error('empty-merge')
  const paths = [...new Set([...changed(w.root, w.base, head), ...applied])].sort()
  const allowed = new Set(s.targets.values())
  for (const path of paths) {
    assertTarget(s.checks, path)
    if (!allowed.has(path)) throw new Error('target-denied')
  }
  return Object.freeze({
    base: w.base, head, target, tree, paths: Object.freeze(paths),
    fence: w.fence, epoch: w.epoch, checksVersion: s.checks.version,
  })
}

/** A local check is useful for diagnosis. Only a check of the joint tree enables review. */
export function runFrozenChecks(w: CandidateWorktree, review?: MergeCandidate) {
  const s = state(w)
  s.checked = undefined
  const joint = review && computeMergeCandidate(w)
  if (joint && !isDeepStrictEqual(review, joint)) throw new Error('stale-review')
  const tree = joint?.tree ?? candidateHead(w, s)
  for (const path of changed(w.root, w.base, tree)) assertTarget(s.checks, path)
  const entries = git(w.root, ['ls-tree', '-rz', '--full-tree', tree]).split('\0').filter(Boolean)
  for (const entry of entries) {
    if (!/^100(644|755) blob /.test(entry) || entry.includes('\\')) throw new Error('unsafe-check-tree')
    literal(entry.slice(entry.indexOf('\t') + 1))
  }
  const scratch = mkdtempSync(join(s.directory, 'checks-'))
  const root = join(scratch, 'snapshot')
  const index = join(scratch, 'index')
  let passed: boolean
  try {
    mkdirSync(root)
    git(w.root, ['read-tree', tree], index)
    git(w.root, ['checkout-index', '--all', '--prefix=' + root.replaceAll('\\', '/') + '/'], index)
    if (s.checks.files.some(path => !existsSync(join(root, path)))) throw new Error('missing-verifier')
    passed = s.checks.verify(root)
  } catch { throw new Error('check-unavailable') }
  finally { rmSync(scratch, { recursive: true, force: true, maxRetries: 3 }) }
  if (passed !== true) throw new Error('failed-check')
  s.checked = joint
  return true
}

export function commitReviewedIntegration(w: CandidateWorktree, approval: MergeCandidate) {
  const s = state(w)
  if (!s.checked) throw new Error('unchecked-review')
  if (!isDeepStrictEqual(approval, s.checked) || currentTarget(s.repo, w.integrationRef) !== s.checked.target) {
    throw new Error('stale-review')
  }
  const review = computeMergeCandidate(w)
  if (!isDeepStrictEqual(review, s.checked)) throw new Error('stale-review')
  const merged = git(s.repo, [
    'commit-tree', review.tree, '-p', review.target, '-p', review.head, '-m', 'Reviewed mesh integration',
  ])
  for (const path of review.paths) verify(s, w, path)
  if (candidateHead(w, s) !== review.head) throw new Error('stale-review')
  git(s.repo, ['update-ref', '--no-deref', w.integrationRef, merged, review.target])
  s.merged = review.head
  s.checked = undefined
  return merged
}

export function disposeCandidateWorktree(w: CandidateWorktree) {
  const s = state(w)
  requireClean(w.root)
  const head = git(w.root, ['rev-parse', 'HEAD'])
  if (head !== s.head || (head !== w.base && head !== s.merged)) throw new Error('unmerged-worktree')
  if (s.merged) git(s.repo, ['merge-base', '--is-ancestor', s.merged, w.integrationRef])
  git(s.repo, ['worktree', 'remove', '--', w.root])
  live.delete(w)
}
