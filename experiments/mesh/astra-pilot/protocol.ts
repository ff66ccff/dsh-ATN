import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { z } from 'zod'
import { parseJson } from '../../../src/mesh/protocol/json.ts'
import { generate, register } from '../corpus/index.ts'
import { integer, randomStream } from '../plan.ts'
import { hardStopMicroUsd, priceSchema, readPrice, warningMicroUsd } from '../preflight.ts'

const arms = z.strictObject({ 'solo-one': z.literal(1), 'solo-batch': z.literal(6) })
type Label = keyof z.infer<typeof arms>
const actionBytes = 16_384
const balance = z.int().nonnegative().nullable()
export const protocol = z.strictObject({
  version: z.literal('astra-pilot-v1'),
  phase: z.literal('pilot'),
  provider: z.literal('ccs-pirte-copy'),
  model: z.literal('gpt-6.3-astra'),
  reasoning: z.literal('max'),
  concurrency: z.literal(8),
  tools: z.array(z.string()).length(0),
  actionProtocol: z.literal('read-submit-json-v1'),
  arms,
  families: z.tuple([z.literal('serial'), z.literal('parallel'), z.literal('counterexample'), z.literal('counterexample')]),
  seeds: z.tuple([z.literal(17), z.literal(31), z.literal(47)]),
  orderSeed: z.literal(20261226),
  injection: z.strictObject({
    mode: z.literal('external-time'), atMs: z.literal(60_000), version: z.literal('r2'), maxLatenessMs: z.literal(1_000),
  }),
  limits: z.strictObject({
    requests: z.literal(8), maxRetries: z.literal(0), maxInputTokens: z.literal(4096), maxOutputTokens: z.literal(4096),
    requestMs: z.literal(120_000), elapsedMs: z.literal(600_000), readBytes: z.literal(262_144),
    actionBytes: z.literal(actionBytes),
  }),
  pricingMode: z.enum(['metered', 'unlimited-unpriced']).optional(),
  price: priceSchema,
  budget: z.strictObject({
    warningMicroUsd: z.literal(warningMicroUsd), hardStopMicroUsd: z.literal(hardStopMicroUsd),
    spentMicroUsd: balance, reservedMicroUsd: balance,
  }),
})

export function instructions(maxRefs: number) {
  return '每轮只输出一个 JSON 对象，不加解释。读取用 {"action":"read","refs":[{"id":"…","version":"…"}]}，' +
    '每次至少一份，最多 ' + maxRefs + ' 份。只使用已开放的定位符。结果按请求顺序返回，不可读为 null。' +
    '答复用 {"action":"submit","answer":{}}，在 answer 中按题面填写完整答案。若收到更新，可重新读取并提交，最后一次答复为准。'
}

const ref = z.strictObject({ id: z.string().regex(/^[0-9a-f]{24}$/), version: z.enum(['r1', 'r2']) })
const submit = z.strictObject({ action: z.literal('submit'), answer: z.record(z.string(), z.unknown()) })

export function parseAction(arm: Label, raw: string) {
  const limit = arms.shape[arm].value
  if (Buffer.byteLength(raw) > actionBytes) throw new Error('oversized-action')
  const read = z.strictObject({ action: z.literal('read'), refs: z.array(ref).min(1).max(limit) })
  // parseJson rejects duplicate keys. Restore ordinary JSON prototypes for the corpus equality check.
  return z.discriminatedUnion('action', [read, submit]).parse(structuredClone(parseJson(raw)))
}

export function preview(input: unknown) {
  const c = protocol.parse(input)
  const runs = c.families.length * c.seeds.length * Object.keys(c.arms).length
  const maxRequests = runs * c.limits.requests
  const maxTokens = maxRequests * (c.limits.maxInputTokens + c.limits.maxOutputTokens)
  const pricingMode = c.pricingMode ?? 'metered'
  const unpriced = pricingMode === 'unlimited-unpriced'
  const price = unpriced ? null : readPrice(c.price)
  const maxCostMicroUsd = price ? integer(maxRequests * price.cost(c.limits)) : null
  const { spentMicroUsd, reservedMicroUsd } = c.budget
  const known = unpriced ? null : integer((spentMicroUsd ?? 0) + (reservedMicroUsd ?? 0) + (maxCostMicroUsd ?? 0))
  const blockers: string[] = []
  if (!unpriced && !price) blockers.push('unknown-price')
  if (!unpriced && (spentMicroUsd === null || reservedMicroUsd === null)) blockers.push('unknown-ledger')
  const exposureMicroUsd = blockers.length ? null : known
  const budgetStatus = known === null ? 'unpriced' : known >= hardStopMicroUsd ? 'hard-stop'
    : exposureMicroUsd === null ? 'unknown' : known >= warningMicroUsd ? 'warning' : 'ok'
  if (budgetStatus === 'hard-stop') blockers.push('hard-stop')
  const pricingAllowed = blockers.length === 0
  blockers.push('live-adapter-unverified')
  if (!unpriced) blockers.push('paid-approval-required')
  return {
    mode: 'offline-protocol', model: c.provider + '/' + c.model, reasoning: c.reasoning, concurrency: c.concurrency,
    runs, maxRequests, maxTokens, priceStatus: price?.status ?? 'unknown', maxCostMicroUsd, exposureMicroUsd,
    pricingMode, pricingAllowed, costClaimsAllowed: false,
    warningMicroUsd: unpriced ? null : warningMicroUsd, hardStopMicroUsd: unpriced ? null : hardStopMicroUsd,
    budgetStatus, blockers, issuedRequests: 0, executable: false, retentionEligible: false,
  }
}

function sha256(text: string) {
  return createHash('sha256').update(text).digest('hex')
}

// No fixture, answer, private seed or live credential belongs in the registration.
export function freezePilot(input: unknown, privateSeeds: unknown) {
  const config = protocol.parse(input)
  const seeds = z.array(z.string().regex(/^[a-f0-9]{64}$/)).length(config.families.length).parse(privateSeeds)
  if (new Set(seeds).size !== seeds.length) throw new Error('duplicate-seed')
  const questions = config.families.map((family, i) => register(generate(family, seeds[i])))
  return freezeQuestions(config, questions)
}

// The bank loader has already checked the complete private and public package.
export function freezeQuestions(input: unknown, questions: ReturnType<typeof register>[]) {
  const config = protocol.parse(input)
  if (questions.length !== config.families.length || new Set(questions.map(q => q.id)).size !== questions.length ||
      questions.some((q, i) => q.family !== config.families[i])) throw new Error('invalid-pilot-questions')
  const prompts = {
    'solo-one': instructions(config.arms['solo-one']),
    'solo-batch': instructions(config.arms['solo-batch']),
  }
  const random = randomStream(config.orderSeed)
  const labels: Label[] = ['solo-one', 'solo-batch']
  // Randomize the first pair in each stratum, mirror the next, reverse on each repeat.
  const flips = [random() < 0.5, random() < 0.5]
  const waves = config.seeds.map((seed, repeat) => questions.flatMap(({ id }, i) => {
    const reverse = flips[Math.floor(i / 2)] !== Boolean((i + repeat) % 2)
    return (reverse ? labels.toReversed() : labels).map(arm => ({ questionId: id, seed, arm }))
  }))
  const files = [
    'protocol.ts', 'cli.ts', 'results.ts', '../corpus/index.ts', '../corpus/generate.ts', '../plan.ts', '../preflight.ts',
    '../../../src/mesh/protocol/json.ts', '../../../package-lock.json',
  ]
  const sources = Object.fromEntries(files.map(file =>
    [file, sha256(readFileSync(new URL(file, import.meta.url), 'utf8').replace(/\r\n/g, '\n'))]))
  const manifest = { config, questions, prompts, waves, sources }
  return { manifest, sha256: sha256(JSON.stringify(manifest)) }
}
