import { createHash, randomBytes } from 'node:crypto'
import { DatabaseSync, type SQLInputValue } from 'node:sqlite'
import { z } from 'zod'
import { AttemptUsage, BudgetVector, RoutePriceCard } from './contracts.ts'

const opaque = z.string().refine(s => s.trim().length > 0 && !s.includes('\0'))
const id = opaque.refine(s => s === s.trim())
const natural = z.int().nonnegative()
const positive = z.int().positive()
const budget = BudgetVector
const measured = z.strictObject({ usage: AttemptUsage, price: RoutePriceCard, retainLease: z.boolean() })
const criteria = z.array(z.strictObject({
  criterionId: id, weight: z.number().positive(), checks: z.array(id).min(1),
})).min(1)
const definition = z.strictObject({
  runId: id, repoKey: id, target: id, baseline: id, policyVersion: id, budget, criteria,
})
const workSpec = z.strictObject({
  workId: id, scope: id, reads: z.array(id).optional(), interfaceVersion: id.optional(),
  deadline: positive.optional(), logical: z.array(id).optional(),
  writes: z.array(z.strictObject({ path: id, aliases: z.array(id).optional() })).optional(),
})
const dependency = z.strictObject({
  workId: id, predecessor: id, artifactId: id, version: positive,
  verdict: z.enum(['checked', 'integrated', 'accepted']),
})
const storePlan = z.strictObject({
  attemptId: id, audience: id, payloadDigest: opaque, route: id, priceVersion: id,
  outputLimit: positive, expiry: positive, max: budget, unheldMandatoryTail: budget,
  work: z.array(z.strictObject({ workId: id, rev: positive })).min(1),
})
const candidate = z.strictObject({ artifactId: id, version: positive, workId: id, digest: id, tree: id })
const judgment = z.strictObject({
  artifactId: id, version: positive,
  status: z.enum(['checked', 'integrated', 'accepted', 'failed_check', 'check_unavailable']),
})
const resolution = z.discriminatedUnion('outcome', [
  z.strictObject({ outcome: z.literal('not_dispatched'), evidence: id }),
  z.strictObject({ outcome: z.enum(['confirmed', 'failed']), evidence: id, usage: budget }),
])
const viewer = z.strictObject({ scopeId: id, generation: natural, audiences: z.array(id) })

export type Budget = z.infer<typeof budget>
export type RunDefinition = z.infer<typeof definition>
export type StoreWork = z.infer<typeof workSpec>
export type StorePlan = z.infer<typeof storePlan>
export type Dependency = z.infer<typeof dependency>
export type Candidate = z.infer<typeof candidate>
export type Verdict = z.infer<typeof judgment>
export type Reconciliation = z.infer<typeof resolution>
export type ViewerScope = z.infer<typeof viewer>
export type RunState = 'active' | 'paused' | 'stopping' | 'unresolved' | 'stopped' | 'completed'
export type Receipt = 'initiated' | 'effect_confirmed' | 'recipient_read' | 'recipient_acked' | 'unknown' | 'failed'
export type StoreAuthorization = {
  runId: string
  action: 'create' | 'control' | 'admit' | 'dispatch' | 'lease' | 'settle' | 'release' | 'verify'
    | 'receipt' | 'recover' | 'reconcile' | 'drain' | 'view'
  opId?: string
  plan?: StorePlan
  viewer?: ViewerScope
  verdict?: Verdict
  resolution?: Reconciliation
  receipt?: Receipt
}
export interface StoreOptions {
  /** Trusted, synchronous, local host decision. Bind the principal outside the submitted payload. */
  authorize: (request: StoreAuthorization) => boolean
  now?: () => number
}
export interface Run extends Omit<RunDefinition, 'criteria'> {
  rev: number
  epoch: number
  state: RunState
  criteriaVersion: number
  held: Budget
  settled: Budget
}
export interface Work extends StoreWork {
  rev: number
  epoch: number
  state: 'ready' | 'blocked' | 'claimed' | 'submitted' | 'accepted'
  claim: string | null
}
export interface Attempt {
  runId: string
  attemptId: string
  opId: string
  epoch: number
  fence: number
  state: 'reserved' | 'dispatching' | 'unknown' | 'released' | 'settled' | 'quarantined'
  receipt: Receipt
  drainState: 'active' | 'draining' | 'released'
  plan: StorePlan
  usage: Budget | null
}
export interface Artifact extends Candidate {
  attemptId: string
  workRev: number
  scope: string
  baseline: string
  criteriaVersion: number
  status: Verdict['status'] | 'candidate'
  invalidated: boolean
}
export interface EventFrame {
  type: string
  epoch: number
  rev: number
  prevCursor: string | null
  cursor: string
}

function check(condition: unknown, code: string): asserts condition {
  if (!condition) throw new Error(code)
}

function parse<T>(schema: z.ZodType<T>, input: unknown, code = 'invalid-input'): T {
  const result = schema.safeParse(input)
  check(result.success, code)
  return result.data
}

const json = JSON.stringify
const hash = (value: unknown) => createHash('sha256').update(json(value)).digest('base64url')
const axes = ['tokens', 'microUsd', 'requests'] as const

// The workspace host must supply all physical aliases and the common repository identity.
// A glob owns the entire directory preceding its first pattern-bearing segment.
function pathKey(input: string): string {
  const path = input.normalize('NFC').replaceAll('\\', '/').toLowerCase()
  check(!path.startsWith('/') && !path.includes(':'), 'invalid-path')
  const parts = path.split('/').filter(part => part !== '' && part !== '.')
  check(parts.every(part => !/[. ]$/.test(part)), 'invalid-path')
  const index = parts.findIndex(part => /[*?[\]{}()!]/.test(part))
  return 'path/' + (index < 0 ? parts : parts.slice(0, index)).join('/')
}

function resources(work: StoreWork): string[] {
  const paths = (work.writes ?? []).flatMap(w => [w.path, ...w.aliases ?? []]).map(pathKey)
  return [...new Set([...paths, ...(work.logical ?? []).map(key => 'logical/' + key)])]
}

function overlaps(a: string, b: string): boolean {
  if (a === b) return true
  if (!a.startsWith('path/') || !b.startsWith('path/')) return false
  return a === 'path/' || b === 'path/' || a.startsWith(b + '/') || b.startsWith(a + '/')
}

const schema = `
CREATE TABLE IF NOT EXISTS runs (
  runId TEXT PRIMARY KEY, repoKey TEXT NOT NULL, target TEXT NOT NULL, baseline TEXT NOT NULL,
  policyVersion TEXT NOT NULL, budget TEXT NOT NULL, criteriaVersion INTEGER NOT NULL,
  epoch INTEGER NOT NULL, rev INTEGER NOT NULL,
  state TEXT NOT NULL CHECK(state IN ('active','paused','stopping','unresolved','stopped','completed'))
) STRICT;
CREATE TABLE IF NOT EXISTS criteria (
  runId TEXT NOT NULL REFERENCES runs, criterionId TEXT NOT NULL, version INTEGER NOT NULL,
  weight REAL NOT NULL, checks TEXT NOT NULL, PRIMARY KEY(runId, criterionId, version)
) STRICT;
CREATE TABLE IF NOT EXISTS attempts (
  attemptId TEXT PRIMARY KEY, runId TEXT NOT NULL REFERENCES runs, epoch INTEGER NOT NULL,
  plan TEXT NOT NULL, fence INTEGER NOT NULL UNIQUE, usage TEXT, settlement TEXT,
  state TEXT NOT NULL CHECK(state IN ('reserved','dispatching','unknown','released','settled','quarantined'))
) STRICT;
CREATE INDEX IF NOT EXISTS by_run ON attempts(runId, state);
CREATE TABLE IF NOT EXISTS work_items (
  runId TEXT NOT NULL REFERENCES runs, workId TEXT NOT NULL, spec TEXT NOT NULL,
  rev INTEGER NOT NULL, epoch INTEGER NOT NULL, claim TEXT REFERENCES attempts,
  state TEXT NOT NULL CHECK(state IN ('ready','blocked','claimed','submitted','accepted')),
  CHECK((state='claimed') = (claim IS NOT NULL)), PRIMARY KEY(runId, workId)
) STRICT;
CREATE TABLE IF NOT EXISTS work_dependencies (
  runId TEXT NOT NULL, workId TEXT NOT NULL, predecessor TEXT NOT NULL,
  artifactId TEXT NOT NULL, version INTEGER NOT NULL, verdict TEXT NOT NULL,
  PRIMARY KEY(runId, workId, predecessor, artifactId),
  FOREIGN KEY(runId, workId) REFERENCES work_items, FOREIGN KEY(runId, predecessor) REFERENCES work_items
) STRICT;
CREATE TABLE IF NOT EXISTS artifacts (
  runId TEXT NOT NULL, artifactId TEXT NOT NULL, version INTEGER NOT NULL,
  attemptId TEXT NOT NULL REFERENCES attempts, workId TEXT NOT NULL, workRev INTEGER NOT NULL,
  scope TEXT NOT NULL, digest TEXT NOT NULL, baseline TEXT NOT NULL, tree TEXT NOT NULL,
  criteriaVersion INTEGER NOT NULL, PRIMARY KEY(runId, artifactId, version),
  FOREIGN KEY(runId, workId) REFERENCES work_items
) STRICT;
CREATE TABLE IF NOT EXISTS verdicts (
  runId TEXT NOT NULL, artifactId TEXT NOT NULL, version INTEGER NOT NULL, status TEXT NOT NULL,
  FOREIGN KEY(runId, artifactId, version) REFERENCES artifacts
) STRICT;
CREATE INDEX IF NOT EXISTS verdict_history ON verdicts(runId, artifactId, version);
CREATE TABLE IF NOT EXISTS leases (
  repoKey TEXT NOT NULL, resource TEXT NOT NULL, fence INTEGER NOT NULL,
  attemptId TEXT NOT NULL REFERENCES attempts, expiry INTEGER NOT NULL,
  drainState TEXT NOT NULL CHECK(drainState IN ('active','draining','released')),
  PRIMARY KEY(repoKey, resource)
) STRICT;
CREATE INDEX IF NOT EXISTS by_holder ON leases(attemptId);
CREATE TABLE IF NOT EXISTS holds (
  attemptId TEXT PRIMARY KEY REFERENCES attempts, maximum TEXT NOT NULL,
  state TEXT NOT NULL CHECK(state IN ('held','released','settled'))
) STRICT;
CREATE TABLE IF NOT EXISTS outbox (
  opId TEXT PRIMARY KEY, attemptId TEXT NOT NULL UNIQUE REFERENCES attempts, audience TEXT NOT NULL,
  kind TEXT NOT NULL, payloadDigest TEXT NOT NULL, binding TEXT NOT NULL,
  expectedRev INTEGER NOT NULL, epoch INTEGER NOT NULL
) STRICT;
CREATE TABLE IF NOT EXISTS receipts (
  opId TEXT PRIMARY KEY REFERENCES outbox,
  state TEXT NOT NULL CHECK(state IN ('initiated','effect_confirmed','recipient_read','recipient_acked','unknown','failed'))
) STRICT;
CREATE TABLE IF NOT EXISTS events (
  runId TEXT NOT NULL REFERENCES runs, seq INTEGER NOT NULL, rev INTEGER NOT NULL, epoch INTEGER NOT NULL,
  type TEXT NOT NULL, scope TEXT, details TEXT NOT NULL, nonce TEXT NOT NULL, PRIMARY KEY(runId, seq)
) STRICT;
CREATE VIEW IF NOT EXISTS evidence AS
  SELECT a.*,
    COALESCE((SELECT status FROM verdicts v WHERE v.runId=a.runId AND v.artifactId=a.artifactId
      AND v.version=a.version ORDER BY v.rowid DESC LIMIT 1), 'candidate') AS status,
    EXISTS(SELECT 1 FROM events e WHERE e.runId=a.runId AND e.type='invalidated'
      AND json_extract(e.details,'$.artifactId')=a.artifactId
      AND json_extract(e.details,'$.version')=a.version) AS invalidated
  FROM artifacts a;
`

// Only evidence for the current work and criteria versions can satisfy a dependency.
const missingDependency = `EXISTS (
  SELECT 1 FROM work_dependencies d
  WHERE d.runId=w.runId AND d.workId=w.workId AND NOT EXISTS (
    SELECT 1 FROM evidence a JOIN work_items p ON p.runId=a.runId AND p.workId=a.workId
    JOIN runs r ON r.runId=a.runId
    WHERE a.runId=d.runId AND a.workId=d.predecessor AND a.artifactId=d.artifactId
      AND a.version=d.version AND a.workRev=p.rev AND a.criteriaVersion=r.criteriaVersion AND NOT a.invalidated
      AND (a.status=d.verdict OR a.status='accepted' OR (a.status='integrated' AND d.verdict='checked'))
  )
)`

/** Host-only authority. No asynchronous work, network calls or executor callbacks in write transactions. */
export class AuthorityStore {
  readonly #db: DatabaseSync
  readonly #authorize: StoreOptions['authorize']
  readonly #now: () => number

  constructor(file: string, options: StoreOptions) {
    this.#authorize = options.authorize
    this.#now = options.now ?? Date.now
    this.#db = new DatabaseSync(file)
    try {
      this.#db.exec(`PRAGMA busy_timeout = 5000;
        PRAGMA journal_mode = WAL;
        PRAGMA synchronous = FULL;
        PRAGMA foreign_keys = ON;`)
      const mode = this.#db.prepare('PRAGMA journal_mode').get()?.journal_mode
      check(mode === (file === ':memory:' ? 'memory' : 'wal'), 'wal-unavailable')
      this.write(() => this.#db.exec(schema))
    } catch (error) {
      this.close()
      throw error
    }
  }

  close(): void {
    if (this.#db.isOpen) this.#db.close()
  }

  private write<T>(operation: () => T): T {
    this.#db.exec('BEGIN IMMEDIATE')
    try {
      const result = operation()
      this.#db.exec('COMMIT')
      return result
    } catch (error) {
      if (this.#db.isTransaction) this.#db.exec('ROLLBACK')
      throw error
    }
  }

  private exec(sql: string, ...params: SQLInputValue[]) {
    return this.#db.prepare(sql).run(...params).changes
  }

  private one<T>(sql: string, ...params: SQLInputValue[]): T | undefined {
    return this.#db.prepare(sql).get(...params) as T | undefined
  }

  private rows<T>(sql: string, ...params: SQLInputValue[]): T[] {
    return this.#db.prepare(sql).all(...params) as T[]
  }

  private allow(request: StoreAuthorization) {
    check(this.#authorize(structuredClone(request)) === true, 'unauthorized')
  }

  private current(runId: string, rev: number, epoch: number, active = true): Run {
    const run = this.getRun(runId)
    check(run.epoch === epoch, 'epoch-conflict')
    check(run.rev === rev, 'revision-conflict')
    if (active) check(run.state === 'active', 'run-not-active')
    return run
  }

  private event(run: Run, type: string, scope: string | null, details: object) {
    const { runId, rev, epoch, state, criteriaVersion } = run
    check(this.exec(`UPDATE runs SET rev=rev+1, epoch=?, state=?, criteriaVersion=?
      WHERE runId=? AND rev=?`, epoch, state, criteriaVersion, runId, rev) === 1, 'revision-conflict')
    this.exec('INSERT INTO events VALUES(?,?,?,?,?,?,?,?)',
      runId, rev + 1, rev + 1, epoch, type, scope, json(details), randomBytes(24).toString('base64url'))
  }

  getRun(runId: string): Run {
    // A single statement gives readers one snapshot, including all three accounting dimensions.
    const totals = (column: string) => axes.map(axis =>
      `'${axis}', COALESCE(SUM(json_extract(${column}, '$.${axis}')), 0)`).join(',')
    const row = this.one<Omit<Run, 'budget' | 'held' | 'settled'> & { budget: string, held: string, settled: string }>(
      `SELECT r.*, json_object(${totals("CASE WHEN h.state='held' THEN h.maximum END")}) AS held,
        json_object(${totals('a.usage')}) AS settled
        FROM runs r LEFT JOIN attempts a ON a.runId=r.runId LEFT JOIN holds h ON h.attemptId=a.attemptId
        WHERE r.runId=? GROUP BY r.runId`, runId)
    check(row, 'run-missing')
    return { ...row, budget: JSON.parse(row.budget), held: JSON.parse(row.held), settled: JSON.parse(row.settled) }
  }

  private insertCriteria(runId: string, version: number, items: RunDefinition['criteria']) {
    for (const c of items) {
      this.exec('INSERT INTO criteria VALUES(?,?,?,?,?)', runId, c.criterionId, version, c.weight, json(c.checks))
    }
  }

  getCriteria(runId: string, version: number): RunDefinition['criteria'] {
    return this.rows<{ criterionId: string, weight: number, checks: string }>(
      'SELECT criterionId,weight,checks FROM criteria WHERE runId=? AND version=? ORDER BY rowid', runId, version)
      .map(row => ({ ...row, checks: JSON.parse(row.checks) }))
  }

  createRun(input: RunDefinition): Run {
    const run = parse(definition, input)
    return this.write(() => {
      this.allow({ runId: run.runId, action: 'create' })
      this.exec(`INSERT INTO runs VALUES(?,?,?,?,?,?,1,1,0,'active')`, run.runId, run.repoKey, run.target,
        run.baseline, run.policyVersion, json(run.budget))
      this.insertCriteria(run.runId, 1, run.criteria)
      this.event(this.getRun(run.runId), 'created', null, {})
      return this.getRun(run.runId)
    })
  }

  reviseCriteria(runId: string, items: RunDefinition['criteria'], rev: number, epoch: number): void {
    this.write(() => {
      this.allow({ runId, action: 'control' })
      const run = this.current(runId, rev, epoch)
      check(!this.one('SELECT 1 FROM work_items WHERE runId=? AND claim IS NOT NULL', runId), 'work-claimed')
      this.insertCriteria(runId, ++run.criteriaVersion, parse(criteria, items))
      this.exec("UPDATE work_items SET rev=rev+1,state='blocked' WHERE runId=?", runId)
      this.event(run, 'criteria-revised', null, { version: run.criteriaVersion })
      this.refresh(runId)
    })
  }

  getWork(runId: string, workId: string): Work {
    const row = this.one<{ spec: string } & Pick<Work, 'rev' | 'epoch' | 'state' | 'claim'>>(
      'SELECT spec,rev,epoch,state,claim FROM work_items WHERE runId=? AND workId=?', runId, workId)
    check(row, 'work-missing')
    const { spec, ...state } = row
    return { ...JSON.parse(spec), ...state }
  }

  addWork(runId: string, input: StoreWork, rev: number, epoch: number): void {
    const work = parse(workSpec, input)
    resources(work)
    this.write(() => {
      this.allow({ runId, action: 'control' })
      const run = this.current(runId, rev, epoch)
      this.exec("INSERT INTO work_items VALUES(?,?,?,1,?,NULL,'ready')", runId, work.workId, json(work), epoch)
      this.event(run, 'work-added', work.scope, { workId: work.workId })
    })
  }

  addDependency(runId: string, input: Dependency, rev: number, epoch: number): void {
    const edge = parse(dependency, input)
    const { workId, predecessor, artifactId, version, verdict } = edge
    this.write(() => {
      this.allow({ runId, action: 'control' })
      const run = this.current(runId, rev, epoch)
      const work = this.getWork(runId, workId)
      this.getWork(runId, predecessor)
      check(work.state === 'ready' || work.state === 'blocked', 'work-locked')
      check(!this.one(`WITH RECURSIVE ancestors(id) AS (
          SELECT ? UNION SELECT d.predecessor FROM work_dependencies d JOIN ancestors ON d.workId=ancestors.id
          WHERE d.runId=?
        ) SELECT 1 FROM ancestors WHERE id=?`, predecessor, runId, workId), 'dependency-cycle')
      this.exec('INSERT INTO work_dependencies VALUES(?,?,?,?,?,?)', runId, workId, predecessor, artifactId, version, verdict)
      this.exec('UPDATE work_items SET rev=rev+1 WHERE runId=? AND workId=?', runId, workId)
      this.refresh(runId)
      this.event(run, 'dependency-added', work.scope, edge)
    })
  }

  private refresh(runId: string) {
    // Retire derived evidence without editing its history. Rev bumps invalidate every
    // downstream verdict, even one that was about to accept an already integrated tree.
    this.exec(`WITH RECURSIVE stale(workId) AS (
        SELECT w.workId FROM work_items w WHERE w.runId=? AND w.state IN ('submitted','accepted')
          AND ${missingDependency}
        UNION SELECT d.workId FROM work_dependencies d JOIN stale s ON s.workId=d.predecessor WHERE d.runId=?
      ) UPDATE work_items SET state='blocked',rev=rev+1
      WHERE runId=? AND state IN ('submitted','accepted') AND workId IN (SELECT workId FROM stale)`,
      runId, runId, runId)
    this.exec(`UPDATE work_items AS w SET state=CASE WHEN ${missingDependency} THEN 'blocked' ELSE 'ready' END
      WHERE w.runId=? AND w.state IN ('blocked','ready')`, runId)
  }

  getArtifact(runId: string, artifactId: string, version: number): Artifact {
    const item = this.one<Artifact>('SELECT * FROM evidence WHERE runId=? AND artifactId=? AND version=?',
      runId, artifactId, version)
    check(item, 'artifact-missing')
    return { ...item, invalidated: Boolean(item.invalidated) }
  }

  recordVerdict(runId: string, input: Verdict, rev: number, epoch: number): void {
    const verdict = parse(judgment, input)
    const { artifactId, version, status } = verdict
    this.write(() => {
      this.allow({ runId, action: 'verify', verdict })
      const run = this.current(runId, rev, epoch)
      const item = this.getArtifact(runId, artifactId, version)
      const work = this.getWork(runId, item.workId)
      check(!item.invalidated && item.criteriaVersion === run.criteriaVersion && item.workRev === work.rev,
        'stale-artifact')
      const next: Partial<Record<Artifact['status'], Verdict['status']>> = {
        candidate: 'checked', check_unavailable: 'checked', checked: 'integrated', integrated: 'accepted',
      }
      check(next[item.status] && (next[item.status] === status || status === 'failed_check' ||
        status === 'check_unavailable'), 'verdict-transition')
      this.exec('INSERT INTO verdicts VALUES(?,?,?,?)', runId, artifactId, version, status)
      if (status === 'accepted' || status === 'failed_check') {
        this.exec('UPDATE work_items SET state=?,claim=NULL WHERE runId=? AND workId=? AND (claim IS NULL OR claim=?)',
          status === 'accepted' ? 'accepted' : 'ready', runId, item.workId, item.attemptId)
      }
      this.refresh(runId)
      this.event(run, status, item.scope, verdict)
    })
  }

  invalidateArtifact(runId: string, artifactId: string, version: number, rev: number, epoch: number): void {
    this.write(() => {
      this.allow({ runId, action: 'control' })
      const run = this.current(runId, rev, epoch)
      const item = this.getArtifact(runId, artifactId, version)
      if (item.invalidated) return
      this.event(run, 'invalidated', item.scope, { artifactId, version })
      if (item.status !== 'failed_check') {
        this.exec(`UPDATE work_items SET state='ready' WHERE runId=? AND workId=? AND rev=?
          AND state IN ('submitted','accepted')`, runId, item.workId, item.workRev)
      }
      this.refresh(runId)
    })
  }

  getAttempt(attemptId: string): Attempt {
    const row = this.one<Omit<Attempt, 'plan' | 'usage'> & { plan: string, usage: string | null }>(
      `SELECT a.runId,a.attemptId,a.epoch,a.plan,a.state,a.fence,a.usage,o.opId,r.state AS receipt,
        COALESCE((SELECT drainState FROM leases WHERE attemptId=a.attemptId LIMIT 1),'released') AS drainState
        FROM attempts a JOIN outbox o USING(attemptId) JOIN receipts r USING(opId) WHERE attemptId=?`, attemptId)
    check(row, 'attempt-missing')
    return { ...row, plan: JSON.parse(row.plan), usage: row.usage === null ? null : JSON.parse(row.usage) }
  }

  private checkWork(run: Run, plan: StorePlan, claimed: boolean): string[] {
    const keys: string[] = []
    check(new Set(plan.work.map(w => w.workId)).size === plan.work.length, 'duplicate-work')
    for (const { workId, rev } of plan.work) {
      const work = this.getWork(run.runId, workId)
      check(work.epoch === run.epoch && work.rev === rev, 'work-revision')
      check(work.scope === plan.audience, 'scope-mismatch')
      check(claimed ? work.claim === plan.attemptId : work.state === 'ready', 'work-not-ready')
      check(!this.one(`SELECT 1 FROM work_items w WHERE w.runId=? AND w.workId=? AND ${missingDependency}`,
        run.runId, workId), 'dependency-mismatch')
      check(work.deadline === undefined || plan.expiry <= work.deadline, 'work-deadline')
      const group = resources(work)
      check(!group.some(key => keys.some(k => overlaps(key, k))), 'lease-conflict')
      keys.push(...group)
    }
    return keys
  }

  admitPlan(runId: string, input: StorePlan, expectedRev: number, expectedEpoch: number, opId: string): Attempt {
    parse(id, opId)
    parse(budget, input.max, 'invalid-budget')
    parse(budget, input.unheldMandatoryTail, 'invalid-budget')
    const plan = parse(storePlan, input)
    const { attemptId, max, unheldMandatoryTail, audience, payloadDigest, expiry } = plan
    const binding = hash([runId, plan])
    return this.write(() => {
      this.allow({ runId, action: 'admit', plan, opId })
      const prior = this.one<{ attemptId: string, binding: string }>(
        'SELECT attemptId,binding FROM outbox WHERE opId=?', opId)
      if (prior) {
        check(prior.binding === binding, 'op-id-conflict')
        return this.getAttempt(prior.attemptId)
      }
      const run = this.current(runId, expectedRev, expectedEpoch)
      const keys = this.checkWork(run, plan, false)
      check(expiry > this.#now(), 'expired')
      check(max.requests > 0 && plan.outputLimit <= max.tokens, 'invalid-budget')
      for (const axis of axes) {
        const remaining = run.budget[axis] - run.settled[axis] - run.held[axis] - unheldMandatoryTail[axis]
        check(max[axis] <= remaining, 'budget-exceeded')
      }
      // Expiry is not proof of drain. Only released rows can be taken over.
      const occupied = this.rows<{ resource: string }>(
        "SELECT resource FROM leases WHERE repoKey=? AND drainState<>'released'", run.repoKey)
      check(!keys.some(key => occupied.some(row => overlaps(key, row.resource))), 'lease-conflict')
      const { fence } = this.one<{ fence: number }>('SELECT COALESCE(MAX(fence),0)+1 AS fence FROM attempts')!
      check(Number.isSafeInteger(fence), 'fence-exhausted')
      this.exec(`INSERT INTO attempts(attemptId,runId,epoch,plan,fence,state) VALUES(?,?,?,?,?,'reserved')`,
        attemptId, runId, expectedEpoch, json(plan), fence)
      for (const { workId, rev } of plan.work) {
        check(this.exec(`UPDATE work_items SET claim=?,state='claimed'
          WHERE runId=? AND workId=? AND rev=? AND claim IS NULL AND state='ready'`,
          attemptId, runId, workId, rev) === 1, 'work-not-ready')
      }
      this.exec("INSERT INTO holds VALUES(?,?,'held')", attemptId, json(max))
      for (const key of keys) {
        check(this.exec(`INSERT INTO leases VALUES(?,?,?,?,?,'active') ON CONFLICT(repoKey,resource)
          DO UPDATE SET fence=excluded.fence, attemptId=excluded.attemptId, expiry=excluded.expiry, drainState='active'
          WHERE leases.drainState='released' AND leases.fence<excluded.fence`,
          run.repoKey, key, fence, attemptId, expiry) === 1, 'lease-conflict')
      }
      this.exec("INSERT INTO outbox VALUES(?,?,?,'dispatch',?,?,?,?)",
        opId, attemptId, audience, payloadDigest, binding, expectedRev, expectedEpoch)
      this.exec("INSERT INTO receipts VALUES(?,'initiated')", opId)
      this.event(run, 'reserved', audience, { attemptId, opId, fence })
      return this.getAttempt(attemptId)
    })
  }

  private live(run: Run, attempt: Attempt, fence: number) {
    check(attempt.epoch === run.epoch, 'epoch-conflict')
    check(run.state === 'active', 'run-not-active')
    check(attempt.fence === fence, 'stale-fence')
    check(attempt.plan.expiry > this.#now(), 'expired')
    const keys = this.checkWork(run, attempt.plan, true)
    const held = this.rows<{ resource: string }>(`SELECT resource FROM leases
      WHERE repoKey=? AND attemptId=? AND fence=? AND expiry=? AND drainState='active'`,
      run.repoKey, attempt.attemptId, fence, attempt.plan.expiry)
    check(keys.every(key => held.some(row => row.resource === key)), 'stale-fence')
  }

  assertLease(attemptId: string, fence: number): void {
    this.write(() => {
      const attempt = this.getAttempt(attemptId)
      this.allow({ runId: attempt.runId, action: 'lease', plan: attempt.plan })
      check(attempt.drainState === 'active', 'lease-not-active')
      this.live(this.getRun(attempt.runId), attempt, fence)
    })
  }

  markDispatching(attemptId: string): void {
    this.write(() => {
      const attempt = this.getAttempt(attemptId)
      const run = this.getRun(attempt.runId)
      this.allow({ runId: run.runId, action: 'dispatch', plan: attempt.plan, opId: attempt.opId })
      check(attempt.epoch === run.epoch, 'epoch-conflict')
      check(attempt.state === 'reserved', 'not-reserved')
      this.live(run, attempt, attempt.fence)
      this.exec("UPDATE attempts SET state='dispatching' WHERE attemptId=?", attemptId)
      this.event(run, 'dispatching', attempt.plan.audience, { attemptId })
    })
  }

  private setDrain(attemptId: string, state: 'draining' | 'released') {
    this.exec("UPDATE leases SET drainState=? WHERE attemptId=? AND drainState<>'released'", state, attemptId)
  }

  private finish(attempt: Attempt, state: 'released' | 'settled' | 'quarantined', receipt: Receipt,
    usage: Budget | null, settlement: string | null, submissions: Candidate[] = [], retain = false) {
    const { attemptId, opId, runId } = attempt
    this.exec('UPDATE attempts SET state=?,usage=?,settlement=? WHERE attemptId=?',
      state, usage === null ? null : json(usage), settlement, attemptId)
    check(this.exec("UPDATE holds SET state=? WHERE attemptId=? AND state='held'",
      usage === null ? 'released' : 'settled', attemptId) === 1, 'hold-closed')
    this.exec('UPDATE receipts SET state=? WHERE opId=?', receipt, opId)
    // A paid edit still owns its fenced executor until approval, rejection or stop.
    if (retain) return
    this.setDrain(attemptId, usage === null ? 'released' : 'draining')
    for (const { workId } of attempt.plan.work) {
      const submitted = submissions.some(a => a.workId === workId)
      this.exec('UPDATE work_items SET claim=NULL,state=? WHERE runId=? AND workId=? AND claim=?',
        submitted ? 'submitted' : 'ready', runId, workId, attemptId)
    }
    this.refresh(runId)
  }

  releaseHold(attemptId: string): void {
    this.write(() => {
      const attempt = this.getAttempt(attemptId)
      this.allow({ runId: attempt.runId, action: 'release', plan: attempt.plan })
      check(attempt.state === 'reserved', 'not-undispatched')
      this.finish(attempt, 'released', 'failed', null, null)
      this.event(this.getRun(attempt.runId), 'released', attempt.plan.audience, { attemptId })
    })
  }

  settleAttempt(attemptId: string, input: Budget, artifacts: Candidate[] = [], measurement?: z.infer<typeof measured>): Attempt {
    const usage = parse(budget, input, 'invalid-budget')
    const items = parse(z.array(candidate), artifacts)
    const meter = measurement && parse(measured, measurement)
    const digest = hash(meter ? [usage, items, meter] : [usage, items])
    return this.write(() => {
      const attempt = this.getAttempt(attemptId)
      const { runId, plan } = attempt
      const run = this.getRun(runId)
      this.allow({ runId, action: 'settle', plan })
      if (attempt.state === 'settled' || attempt.state === 'quarantined') {
        check(this.one('SELECT 1 FROM attempts WHERE attemptId=? AND settlement=?', attemptId, digest),
          'settlement-conflict')
        return attempt
      }
      check(attempt.state === 'dispatching', 'not-dispatching')
      check(axes.every(axis => usage[axis] <= plan.max[axis]), 'usage-exceeds-hold')
      // An obsolete result is still billable. It must never become evidence.
      const stale = attempt.epoch !== run.epoch || run.state !== 'active' || plan.expiry <= this.#now() ||
        plan.work.some(w => this.one(`SELECT 1 FROM work_items w
          WHERE w.runId=? AND w.workId=? AND (w.rev<>? OR ${missingDependency})`, runId, w.workId, w.rev))
      if (!stale) {
        check(new Set(items.map(a => a.workId)).size === items.length, 'duplicate-candidate')
        for (const a of items) {
          const work = plan.work.find(w => w.workId === a.workId)
          check(work, 'work-missing')
          check(this.exec(`INSERT INTO artifacts VALUES(?,?,?,?,?,?,?,?,?,?,?)
            ON CONFLICT(runId,artifactId,version) DO NOTHING`,
            runId, a.artifactId, a.version, attemptId, a.workId, work.rev, plan.audience, a.digest, run.baseline,
            a.tree, run.criteriaVersion) === 1, 'artifact-conflict')
        }
      }
      const retain = !!meter?.retainLease && !stale
      if (retain) {
        check(!items.length && plan.work.length === 1 && attempt.drainState === 'active', 'invalid-edit')
        this.live(run, attempt, attempt.fence)
      }
      this.finish(attempt, stale ? 'quarantined' : 'settled', 'effect_confirmed', usage, digest, stale ? [] : items, retain)
      this.updateStop(run)
      this.event(run, stale ? 'quarantined' : 'settled', plan.audience, { attemptId, usage, digest, meter })
      return this.getAttempt(attemptId)
    })
  }

  stageEdit(attemptId: string, input: Candidate): void {
    const item = parse(candidate, input)
    this.write(() => {
      const attempt = this.getAttempt(attemptId)
      const { runId, plan, fence } = attempt
      this.allow({ runId, action: 'lease', plan })
      const run = this.getRun(runId)
      this.live(run, attempt, fence)
      const work = plan.work[0]
      check(attempt.state === 'settled' && plan.work.length === 1 && item.workId === work.workId &&
        !this.one('SELECT 1 FROM artifacts WHERE attemptId=?', attemptId), 'invalid-edit')
      this.exec('INSERT INTO artifacts VALUES(?,?,?,?,?,?,?,?,?,?,?)', runId, item.artifactId, item.version,
        attemptId, work.workId, work.rev, plan.audience, item.digest, run.baseline, item.tree, run.criteriaVersion)
      this.event(run, 'candidate', plan.audience, item)
    })
  }

  recordPublication(attemptId: string, opId: string, target: string, commit?: string): void {
    this.write(() => {
      const attempt = this.getAttempt(attemptId)
      const { runId, plan } = attempt
      const run = this.getRun(runId)
      this.allow({ runId, action: 'receipt', opId, plan })
      const row = this.one<Artifact>('SELECT * FROM evidence WHERE attemptId=?', attemptId)
      check(row?.status === 'checked' && !row.invalidated && attempt.epoch === run.epoch &&
        run.state === 'active', 'stale-artifact')
      if (!commit) this.live(run, attempt, attempt.fence)
      const pending = this.one<{ type: string }>(
        "SELECT type FROM events WHERE runId=? AND type IN ('publishing','published') AND json_extract(details,'$.opId')=? ORDER BY seq DESC LIMIT 1",
        runId, opId)
      check(commit ? pending?.type === 'publishing' : !pending, 'receipt-transition')
      this.event(run, commit ? 'published' : 'publishing', plan.audience,
        { attemptId, opId, target, tree: row.tree, commit })
    })
  }

  finishEdit(attemptId: string): void {
    this.write(() => {
      const attempt = this.getAttempt(attemptId)
      const { runId, plan } = attempt
      this.allow({ runId, action: 'drain', plan })
      check(attempt.state === 'settled' && attempt.drainState !== 'released', 'not-drainable')
      this.exec("UPDATE work_items SET claim=NULL,state='ready' WHERE claim=?", attemptId)
      this.setDrain(attemptId, 'released')
      const run = this.getRun(runId)
      this.updateStop(run)
      this.event(run, 'drained', plan.audience, { attemptId })
    })
  }

  private freeze(attempt: Attempt) {
    this.exec("UPDATE attempts SET state='unknown' WHERE attemptId=?", attempt.attemptId)
    this.exec("UPDATE receipts SET state='unknown' WHERE opId=?", attempt.opId)
    this.setDrain(attempt.attemptId, 'draining')
  }

  markUnknown(attemptId: string): void {
    this.write(() => {
      const attempt = this.getAttempt(attemptId)
      const run = this.getRun(attempt.runId)
      this.allow({ runId: run.runId, action: 'recover', plan: attempt.plan })
      if (attempt.state === 'unknown') return
      check(attempt.state === 'dispatching' || attempt.state === 'reserved', 'attempt-closed')
      this.freeze(attempt)
      this.updateStop(run)
      this.event(run, 'unknown', attempt.plan.audience, { attemptId })
    })
  }

  /** Called only by the single local D5 writer, before any root can open. A reader never takes ownership. */
  recoverMeshV3Dispatches(): void {
    const runs = this.rows<Pick<Run, 'runId' | 'rev' | 'epoch'>>(`
      SELECT runId, rev, epoch FROM runs r WHERE target='refs/mesh-v3/' || runId || '/integration'
        AND EXISTS (SELECT 1 FROM attempts a WHERE a.runId=r.runId AND a.state IN ('reserved','dispatching'))`)
    for (const { runId, rev, epoch } of runs) this.recoverInterrupted(runId, rev, epoch)
  }

  /** Only the exclusive startup owner can declare the previous writer lost. Opening a reader cannot. */
  recoverInterrupted(runId: string, rev: number, epoch: number): void {
    this.write(() => {
      this.allow({ runId, action: 'recover' })
      const run = this.current(runId, rev, epoch, false)
      const interrupted = this.rows<{ attemptId: string }>(
        "SELECT attemptId FROM attempts WHERE runId=? AND state IN ('dispatching','reserved')", runId)
      for (const { attemptId } of interrupted) {
        const attempt = this.getAttempt(attemptId)
        this.freeze(attempt)
        this.updateStop(run)
        this.event(run, 'unknown', attempt.plan.audience, { attemptId, reason: 'restart' })
        run.rev++
      }
    })
  }

  reconcileUnknown(attemptId: string, input: Reconciliation): void {
    const result = parse(resolution, input)
    this.write(() => {
      const attempt = this.getAttempt(attemptId)
      const run = this.getRun(attempt.runId)
      this.allow({ runId: run.runId, action: 'reconcile', plan: attempt.plan, resolution: result })
      check(attempt.state === 'unknown', 'not-unknown')
      if (result.outcome === 'not_dispatched') {
        this.finish(attempt, 'released', 'failed', null, null)
      } else {
        this.finish(attempt, 'quarantined', result.outcome === 'confirmed' ? 'effect_confirmed' : 'failed',
          result.usage, hash([result.usage, []]))
      }
      this.updateStop(run)
      this.event(run, 'reconciled', attempt.plan.audience, { attemptId, ...result })
    })
  }

  recordReceipt(opId: string, receipt: 'recipient_read' | 'recipient_acked'): void {
    this.write(() => {
      const row = this.one<{ attemptId: string }>('SELECT attemptId FROM outbox WHERE opId=?', opId)
      check(row, 'op-missing')
      const attempt = this.getAttempt(row.attemptId)
      const run = this.getRun(attempt.runId)
      this.allow({ runId: run.runId, action: 'receipt', plan: attempt.plan, receipt, opId })
      check(attempt.epoch === run.epoch, 'epoch-conflict')
      if (attempt.receipt === receipt) return
      check((receipt === 'recipient_read' && attempt.receipt === 'effect_confirmed') ||
        (receipt === 'recipient_acked' && attempt.receipt === 'recipient_read'), 'receipt-transition')
      this.exec('UPDATE receipts SET state=? WHERE opId=?', receipt, opId)
      this.event(run, receipt, attempt.plan.audience, { opId })
    })
  }

  confirmDrained(attemptId: string): void {
    this.write(() => {
      const attempt = this.getAttempt(attemptId)
      const run = this.getRun(attempt.runId)
      this.allow({ runId: run.runId, action: 'drain', plan: attempt.plan })
      check(attempt.drainState === 'draining' && attempt.usage !== null, 'not-drainable')
      this.setDrain(attemptId, 'released')
      this.updateStop(run)
      this.event(run, 'drained', attempt.plan.audience, { attemptId })
    })
  }

  setRunState(runId: string, state: 'active' | 'paused' | 'completed', rev: number, epoch: number): void {
    this.write(() => {
      this.allow({ runId, action: 'control' })
      const run = this.current(runId, rev, epoch, false)
      check((run.state === 'paused' && state === 'active') ||
        (run.state === 'active' && (state === 'paused' || state === 'completed')), 'run-transition')
      if (state === 'completed') {
        check(this.one('SELECT 1 FROM work_items WHERE runId=?', runId) &&
          !this.one("SELECT 1 FROM work_items WHERE runId=? AND state<>'accepted'", runId) &&
          !this.pendingDrain(runId), 'work-incomplete')
      }
      run.state = state
      this.event(run, state, null, {})
    })
  }

  private pendingDrain(runId: string) {
    return this.one(`SELECT 1 FROM leases l JOIN attempts a USING(attemptId)
      WHERE a.runId=? AND l.drainState<>'released'`, runId)
  }

  private updateStop(run: Run) {
    if (run.state !== 'stopping' && run.state !== 'unresolved') return
    const pending = (state: string) => this.one('SELECT 1 FROM attempts WHERE runId=? AND state=?', run.runId, state)
    run.state = pending('unknown') ? 'unresolved' :
      pending('dispatching') || this.pendingDrain(run.runId) ? 'stopping' : 'stopped'
  }

  advanceEpochAndStop(runId: string, expectedRev: number, expectedEpoch: number): Run {
    return this.write(() => {
      this.allow({ runId, action: 'control' })
      const run = this.current(runId, expectedRev, expectedEpoch, false)
      check(run.state === 'active' || run.state === 'paused', 'run-transition')
      run.epoch++
      run.state = 'stopping'
      const reserved = this.rows<{ attemptId: string }>(
        "SELECT attemptId FROM attempts WHERE runId=? AND state='reserved'", runId)
      for (const { attemptId } of reserved) this.finish(this.getAttempt(attemptId), 'released', 'failed', null, null)
      this.exec(`UPDATE leases SET drainState='draining' WHERE drainState='active' AND
        attemptId IN (SELECT attemptId FROM attempts WHERE runId=?)`, runId)
      this.updateStop(run)
      this.event(run, 'stop', null, { state: run.state, reserved })
      return this.getRun(runId)
    })
  }

  readAuthorizedEventsSince(runId: string, viewerScope: ViewerScope, cursor: string | null = null): EventFrame[] {
    const scope = parse(viewer, viewerScope)
    this.allow({ runId, action: 'view', viewer: scope })
    const binding = hash([runId, scope.scopeId, scope.generation, [...new Set(scope.audiences)].sort()])
    const events = this.rows<{ type: string, epoch: number, nonce: string }>(
      `SELECT type,epoch,nonce FROM events WHERE runId=? AND
        (scope IS NULL OR scope IN (SELECT value FROM json_each(?))) ORDER BY seq`, runId, json(scope.audiences))
    // Project both cursor and revision. Exposing the authority revision would reveal hidden mutations.
    const frames: EventFrame[] = []
    let prevCursor: string | null = null
    let found = cursor === null
    for (const [i, event] of events.entries()) {
      const next = hash([binding, event.nonce])
      if (found) frames.push({ type: event.type, epoch: event.epoch, prevCursor, cursor: next, rev: i + 1 })
      if (next === cursor) found = true
      prevCursor = next
    }
    check(found, 'invalid-cursor')
    return frames
  }
}
