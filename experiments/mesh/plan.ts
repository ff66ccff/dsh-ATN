import { createHash } from 'node:crypto'

export const arms = Object.freeze(['S', 'N', 'P', 'M', 'no-board', 'tree', 'text', 'fixed'] as const)
export const families = Object.freeze(['counterexample', 'serial', 'parallel', 'recovery'] as const)
export type Arm = typeof arms[number]
export type Family = typeof families[number]
const seeds = Object.freeze([17, 31, 47] as const)
const metrics = ['tokens', 'requests', 'elapsedMs', 'concurrency', 'spawns', 'readBytes'] as const
export type Usage = Record<typeof metrics[number], number>

export function fields<K extends string>(value: unknown, keys: readonly K[]): Record<K, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      keys.length !== Object.keys(value).length || keys.some(key => !Object.hasOwn(value, key))) {
    throw new Error('Expected exactly these fields: ' + keys.join(', '))
  }
  return value as Record<K, unknown>
}

export function integer(value: unknown, min = 0, max = Number.MAX_SAFE_INTEGER): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < min || value > max) {
    throw new Error('Invalid integer or unsafe total: ' + value)
  }
  return value
}

export function readUsage(value: unknown, minimum = 0): Usage {
  const row = fields(value, metrics)
  return Object.fromEntries(metrics.map(key => [key, integer(row[key], minimum)])) as Usage
}

function digest(value: unknown) {
  if (typeof value !== 'string' || !/^[0-9a-f]{64}$/.test(value)) throw new Error('Expected SHA-256')
  return value
}

export function choice<T extends string>(value: unknown, allowed: readonly T[]): T {
  if (!allowed.includes(value as T)) throw new Error('Expected one of ' + allowed.join(', '))
  return value as T
}

// Mulberry32. Schedule and inference always use independent streams.
export function randomStream(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0
    let t = Math.imul(seed ^ seed >>> 15, 1 | seed)
    t ^= t + Math.imul(t ^ t >>> 7, 61 | t)
    return ((t ^ t >>> 14) >>> 0) / 2 ** 32
  }
}

function readManifest(value: unknown) {
  const input = fields(value, ['version', 'phase', 'tier', 'protocolSha256', 'orderSeed', 'seeds',
    'minPerFamily', 'maxMicroUsdPerToken', 'limits', 'questions'])
  const repeats = input.seeds
  if (!Array.isArray(repeats) || repeats.length !== seeds.length || seeds.some((s, i) => repeats[i] !== s)) {
    throw new Error('Expected fixture seeds 17, 31, 47')
  }
  if (!Array.isArray(input.questions) || !input.questions.length) throw new Error('Expected questions')
  const ids = new Set<string>(), hashes = new Set<string>()
  const questions = Array.from(input.questions, item => {
    const { id, family, sha256 } = fields(item, ['id', 'family', 'sha256'])
    if (typeof id !== 'string' || !id || id.trim() !== id) throw new Error('Invalid question id')
    const hash = digest(sha256)
    if (ids.has(id) || hashes.has(hash)) throw new Error('Duplicate question id or content')
    ids.add(id)
    hashes.add(hash)
    return Object.freeze({ id, family: choice(family, families), sha256: hash })
  })
  // Reconstruct every object in schema order. Arrays preserve their registered order.
  return Object.freeze({
    version: integer(input.version, 1, 1),
    phase: choice(input.phase, ['pilot', 'holdout']),
    tier: choice(input.tier, ['strong', 'weak']),
    protocolSha256: digest(input.protocolSha256),
    orderSeed: integer(input.orderSeed, 0, 0xffffffff),
    seeds,
    minPerFamily: integer(input.minPerFamily, 30),
    maxMicroUsdPerToken: input.maxMicroUsdPerToken === null ? null : integer(input.maxMicroUsdPerToken),
    limits: Object.freeze(readUsage(input.limits, 1)),
    questions: Object.freeze(questions),
  })
}

type Block = Readonly<{ questionId: string, seed: number, order: readonly Arm[] }>

function schedule(manifest: ReturnType<typeof readManifest>) {
  const random = randomStream(manifest.orderSeed)
  const base = [...arms]
  for (let i = base.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1))
    ;[base[i], base[j]] = [base[j], base[i]]
  }

  // Rotate mirrored slots, flipping each pair independently. The next block
  // reverses every precedence relation. Four pairs fill all eight positions.
  const blocks: Block[] = []
  const half = arms.length / 2
  for (const { id } of manifest.questions) {
    for (const seed of seeds) {
      const i = blocks.length
      const order: Arm[] = []
      if (i % 2) {
        order.push(...blocks[i - 1].order.toReversed())
      } else {
        for (let j = 0; j < half; j++) {
          const slot = (j + i / 2) % half
          const flip = random() < 0.5 ? half : 0
          order[slot] = base[j + flip]
          order[arms.length - 1 - slot] = base[j + half - flip]
        }
      }
      blocks.push(Object.freeze({ questionId: id, seed, order: Object.freeze(order) }))
    }
  }
  return Object.freeze(blocks)
}

export function makePlan(value: unknown, expectedSha256?: string) {
  const manifest = readManifest(value)
  const sha256 = createHash('sha256').update(JSON.stringify(manifest)).digest('hex')
  if (expectedSha256 !== undefined && sha256 !== expectedSha256) throw new Error('Manifest SHA-256 mismatch')
  const runs = integer(manifest.questions.length * seeds.length * arms.length)
  const maxRequests = integer(runs * manifest.limits.requests)
  const maxTokens = integer(runs * manifest.limits.tokens)
  const maxCostMicroUsd = manifest.maxMicroUsdPerToken === null ? null : integer(maxTokens * manifest.maxMicroUsdPerToken)
  const bounds = Object.freeze({ runs, maxRequests, maxTokens, maxCostMicroUsd })
  return Object.freeze({ manifest, sha256, blocks: schedule(manifest), bounds })
}

export type Plan = ReturnType<typeof makePlan>
