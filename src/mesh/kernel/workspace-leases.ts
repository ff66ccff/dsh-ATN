import { randomUUID } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { existsSync, lstatSync, realpathSync } from 'node:fs'
import { join, posix, resolve } from 'node:path'
import { isDeepStrictEqual } from 'node:util'

export type WorkspaceMode = 'inherit' | 'share' | 'branch'
export type GitRunner = (cwd: string, args: readonly string[]) => string
export interface WorkspaceOptions {
  repo: string
  directory?: string
  git?: GitRunner
  ttlMs?: number
  now?: () => number
  run?: string
}
interface Workspace {
  cwd: string
  mode: WorkspaceMode
  base: string
  branch?: string
  merged?: string
}
export interface Review {
  fence?: string
  base: string
  target: string
  head: string
  tree: string
  paths: string[]
  dirty: boolean
  conflicts: boolean
}
interface Lease {
  fence: string
  paths: string[]
  until: number
}

function runGit(cwd: string, args: readonly string[]): string {
  try {
    return execFileSync('git', ['-c', 'core.hooksPath=/dev/null', ...args], {
      cwd, windowsHide: true, encoding: 'utf8', stdio: 'pipe', timeout: 60000,
    }).trimEnd()
  } catch (error) {
    if (args[0] === 'merge-tree' && (error as { status?: number }).status === 1) return ''
    throw new Error('git-operation-failed')
  }
}

function safeId(id: string) {
  if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(id)) throw new Error('invalid-workspace-id')
  return id
}
function normalize(path: string, pattern = false) {
  const parts = path.replaceAll('\\', '/').split('/')
    .filter((part, index, all) => part !== '.' || index === all.length - 1)
  if (parts.some(part => !part || /[. ]$|[\x00-\x1f:"<>|[\]{}!()]/u.test(part) ||
    (!pattern && /[*?]/u.test(part)) || part.normalize('NFKC') !== part ||
    /^(?:\.git(?:~\d+)?|git~\d+|con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/i.test(part))) {
    throw new Error('unsafe-path')
  }
  return parts.join('/')
}

// Conservatively lock the literal prefix of each glob. Match actual writes against the full pattern.
function prefix(path: string) {
  const parts = normalize(path, true).toLowerCase().split('/')
  const index = parts.findIndex(p => /[*?]/.test(p))
  return (index < 0 ? parts : parts.slice(0, index)).join('/')
}
export function overlap(a: string, b: string) {
  const x = prefix(a)
  const y = prefix(b)
  return !x || !y || (x + '/').startsWith(y + '/') || (y + '/').startsWith(x + '/')
}

function checkComponents(root: string, path: string) {
  let current = root
  for (const part of path.split('/')) {
    current = join(current, part)
    const stat = lstatSync(current, { throwIfNoEntry: false })
    if (!stat) break
    if (stat.isSymbolicLink() || (stat.isFile() && stat.nlink > 1) ||
      (stat.isDirectory() && existsSync(join(current, '.git')))) throw new Error('unsafe-path')
  }
}

const repositories = new Map<string, Set<Lease>>()

export class WorkspaceLeases {
  readonly integrationRef: string
  readonly #repo: string
  readonly #run: string
  readonly #now: () => number
  readonly #ttl: number
  readonly #git: GitRunner
  readonly #trees = new Map<string, Workspace>()
  readonly #leases = new Map<string, Lease>()
  #repositoryId?: string
  #stopped = false

  constructor(private readonly options: WorkspaceOptions) {
    this.#repo = realpathSync.native(options.repo)
    this.#run = safeId(options.run ?? randomUUID())
    this.integrationRef = 'refs/mesh/' + this.#run + '/integration'
    this.#git = options.git ?? runGit
    this.#now = options.now ?? Date.now
    this.#ttl = options.ttlMs ?? 60000
    if (!Number.isSafeInteger(this.#ttl) || this.#ttl <= 0) throw new Error('invalid-ttl')
  }
  #identity() {
    // Linked checkouts have different working directories and one common Git directory.
    if (!this.#repositoryId) {
      const common = this.#git(this.#repo, ['rev-parse', '--path-format=absolute', '--git-common-dir'])
      this.#repositoryId = (this.options.git ? resolve(common) : realpathSync.native(common)).toLowerCase()
    }
    return this.#repositoryId
  }

  #workspace(actor: string) {
    const tree = this.#trees.get(actor)
    if (!tree) throw new Error('missing-workspace')
    return tree
  }
  #target() {
    return this.#git(this.#repo, ['for-each-ref', '--format=%(objectname)', this.integrationRef])
  }
  createWorkspace(actor: string, mode: WorkspaceMode): Readonly<Workspace> {
    if (this.#stopped) throw new Error('stopped')
    safeId(actor)
    if (this.#trees.has(actor)) throw new Error('duplicate-workspace')
    if (mode === 'inherit') {
      const tree = { mode, cwd: this.#repo, base: '' }
      this.#trees.set(actor, tree)
      return { ...tree }
    }
    if (!this.options.directory || !['share', 'branch'].includes(mode)) throw new Error('invalid-workspace')
    const cwd = resolve(this.options.directory, this.#run + '-' + actor)
    if (existsSync(cwd)) throw new Error('workspace-exists')
    const base = this.#git(this.#repo, ['rev-parse', '--verify', 'HEAD^{commit}'])
    if (!this.#target()) this.#git(this.#repo, ['update-ref', this.integrationRef, base, '0'.repeat(base.length)])
    const branch = mode === 'branch' ? 'mesh/' + this.#run + '/' + actor : undefined
    this.#git(this.#repo, ['worktree', 'add', ...(branch ? ['-b', branch] : ['--detach']), cwd, base])
    const tree = { mode, cwd, base, branch }
    this.#trees.set(actor, tree)
    return { ...tree }
  }
  list() {
    return [...this.#trees].map(([id, tree]) => ({
      id, mode: tree.mode, leaseUntil: this.#leases.get(id)?.until ?? null,
    }))
  }
  stop() {
    this.#stopped = true
    for (const id of this.#leases.keys()) this.release(id)
  }
  acquire(actor: string, paths: readonly string[]) {
    if (this.#stopped) throw new Error('stopped')
    const { cwd } = this.#workspace(actor)
    const requested = [...new Set(paths.map(path => normalize(path, true)))].sort()
    if (!requested.length) throw new Error('empty-lease')
    const key = this.#identity()
    const shared = repositories.get(key) ?? new Set<Lease>()
    const now = this.#now()
    for (const path of requested) {
      checkComponents(cwd, path)
      for (const other of shared) {
        if (other !== this.#leases.get(actor) && other.until > now && other.paths.some(p => overlap(path, p))) {
          throw new Error('lease-conflict')
        }
      }
    }
    this.release(actor)
    const lease = { paths: requested, until: now + this.#ttl, fence: randomUUID() }
    this.#leases.set(actor, lease)
    shared.add(lease)
    repositories.set(key, shared)
    return lease.until
  }
  #active(actor: string) {
    const lease = this.#leases.get(actor)
    if (!lease || lease.until <= this.#now()) throw new Error('write-lease-required')
    return lease
  }
  renew(actor: string) {
    const lease = this.#active(actor)
    lease.until = this.#now() + this.#ttl
    return lease.until
  }
  release(actor: string) {
    const lease = this.#leases.get(actor)
    if (!lease) return
    const key = this.#identity()
    const shared = repositories.get(key)
    shared?.delete(lease)
    if (!shared?.size) repositories.delete(key)
    this.#leases.delete(actor)
  }
  authorizeWrite(actor: string, targetPath: string) {
    const path = normalize(targetPath)
    const fold = (value: string) => process.platform === 'win32' ? value.toLowerCase() : value
    const target = fold(path)
    if (!this.#active(actor).paths.some(pattern => posix.matchesGlob(target, fold(pattern)))) throw new Error('write-denied')
    checkComponents(this.#workspace(actor).cwd, path)
    return true
  }
  inspectDiff(actor: string): Review {
    const { base, cwd } = this.#workspace(actor)
    if (!base) throw new Error('isolated-workspace-required')
    const head = this.#git(cwd, ['rev-parse', '--verify', 'HEAD^{commit}'])
    const target = this.#target()
    const dirty = !!this.#git(cwd, ['status', '--porcelain=v1', '--untracked-files=all'])
    const paths = this.#git(cwd, ['diff', '--no-renames', '--name-only', '-z', base, head, '--']).split('\0').filter(Boolean)
    const tree = this.#git(cwd, ['merge-tree', '--write-tree', target, head])
    return { base, head, target, tree, paths, dirty, conflicts: !tree, fence: this.#leases.get(actor)?.fence }
  }
  detectMergeConflicts(actor: string) { return this.inspectDiff(actor).conflicts }

  mergeReviewed(actor: string, approval: Review) {
    const review = this.inspectDiff(actor)
    if (review.conflicts) throw new Error('merge-conflict')
    if (review.dirty || !review.paths.length || !isDeepStrictEqual(review, approval)) throw new Error('stale-review')
    const applied = this.#git(this.#repo, ['diff', '--no-renames', '--name-only', '-z', review.target, review.tree, '--'])
    const changes = new Set([...review.paths, ...applied.split('\0').filter(Boolean)])
    for (const path of changes) this.authorizeWrite(actor, path)
    const merged = this.#git(this.#repo, ['commit-tree', review.tree, '-p', review.target, '-p', review.head,
      '-m', 'Reviewed mesh integration'])
    if (this.#active(actor).fence !== review.fence) throw new Error('stale-review')
    this.#git(this.#repo, ['update-ref', this.integrationRef, merged, review.target])
    this.#workspace(actor).merged = review.head
    this.release(actor)
    return merged
  }
  abortMerge(actor: string) {
    this.#workspace(actor)
    this.release(actor)
  }
  disposeWorkspace(actor: string) {
    const tree = this.#workspace(actor)
    if (tree.mode !== 'inherit') {
      const { dirty, head } = this.inspectDiff(actor)
      if (dirty || (head !== tree.base && head !== tree.merged)) throw new Error('unmerged-workspace')
      this.#git(this.#repo, ['worktree', 'remove', tree.cwd])
    }
    this.release(actor)
    this.#trees.delete(actor)
  }
}
