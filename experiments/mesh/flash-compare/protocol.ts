import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { isDeepStrictEqual } from 'node:util'
import { FLASH_PROVIDER as PROVIDER_ID } from '../flash-cost-ledger.ts'
import { z } from 'zod'
import { loadTaskbank } from '../corpus/taskbank.ts'
import { register, type Fixture } from '../corpus/index.ts'
import { randomStream } from '../plan.ts'

export const FLASH_COMPARE_VERSION = 'deepseek-flash-compare-v1' as const
export const FLASH_MODEL = 'deepseek-v4.1-flash' as const
export const FLASH_FAMILIES = ['serial', 'parallel', 'counterexample', 'counterexample'] as const
export const FLASH_REPEATS = [17, 31, 47] as const

const digest = (text: string | Buffer) => createHash('sha256').update(text).digest('hex')
const shaSchema = z.string().regex(/^[a-f0-9]{64}$/)
const isoDate = z.iso.datetime()
const rates = z.strictObject({
  input: z.number().finite().nonnegative(),
  output: z.number().finite().nonnegative(),
  cacheRead: z.number().finite().nonnegative(),
  cacheWrite: z.number().finite().nonnegative(),
})

const modelSchema = z.strictObject({
  id: z.string().min(1),
  name: z.string().min(1),
  api: z.string().min(1),
  contextWindow: z.number().int().positive().optional(),
  catalogFree: z.boolean(),
  referenceCostPerMillion: rates,
})

export const catalogRecordSchema = z.strictObject({
  version: z.literal(1),
  round: z.literal(11),
  startedAt: isoDate,
  checkedAt: isoDate,
  targetModel: z.literal(FLASH_MODEL),
  provider: z.literal(PROVIDER_ID),
  status: z.literal('available'),
  failure: z.null(),
  catalog: z.strictObject({
    checkedAt: isoDate,
    provider: z.literal(PROVIDER_ID),
    models: z.array(modelSchema).min(1),
  }),
  readOnly: z.literal(true),
  issuedModelCalls: z.literal(0),
  causalClaim: z.literal(false),
  limitation: z.string().min(1),
})

export type CatalogRecord = z.infer<typeof catalogRecordSchema>

const soloBindingSchema = z.strictObject({
  status: z.literal('enabled'),
  execution: z.literal('offline-solo-one'),
  protocol: z.literal('read-submit-json-v1'),
  tools: z.array(z.string()).length(0),
})

const mBindingSchema = z.strictObject({
  status: z.literal('benchmark-only'),
  execution: z.literal('benchmark-only'),
  layout: z.literal('C3'),
  protocol: z.literal('mesh-command-core-v1'),
  tools: z.tuple([z.literal('query'), z.literal('contact'), z.literal('record')]),
})

const nativeBindingSchema = z.strictObject({
  status: z.literal('reserved'),
  execution: z.literal('native-team-reserved'),
  protocol: z.literal('dsh-native-team-v1'),
  binding: z.literal('same-question-and-repeat-cells'),
})

export const flashCompareRecipeSchema = z.strictObject({
  version: z.literal(FLASH_COMPARE_VERSION),
  phase: z.literal('exploratory-pilot'),
  provider: z.literal(PROVIDER_ID),
  model: z.literal(FLASH_MODEL),
  arms: z.strictObject({
    'solo-one': soloBindingSchema,
    'M/C3': mBindingSchema,
    N: nativeBindingSchema,
  }),
  families: z.tuple([
    z.literal('serial'), z.literal('parallel'), z.literal('counterexample'), z.literal('counterexample'),
  ]),
  questionOrdinals: z.tuple([z.literal(0), z.literal(0), z.literal(0), z.literal(1)]),
  repeats: z.tuple([z.literal(17), z.literal(31), z.literal(47)]),
  orderSeed: z.literal(20261226),
  injection: z.strictObject({
    mode: z.literal('external-time'),
    atMs: z.literal(60_000),
    version: z.literal('r2'),
    maxLatenessMs: z.literal(1_000),
  }),
  limits: z.strictObject({
    maxRequestsPerCell: z.literal(8),
    maxRetries: z.literal(0),
    maxInputTokens: z.literal(4_096),
    maxOutputTokens: z.literal(4_096),
    requestMs: z.literal(120_000),
    elapsedMs: z.literal(600_000),
    readBytes: z.literal(262_144),
    actionBytes: z.literal(16_384),
    globalConcurrency: z.literal(8),
  }),
})

export type FlashCompareRecipe = z.infer<typeof flashCompareRecipeSchema>

const cellSchema = z.strictObject({
  questionId: z.string().min(1),
  questionSha256: shaSchema,
  family: z.enum(['serial', 'parallel', 'counterexample']),
  clusterId: z.string().min(1),
  seed: z.union([z.literal(17), z.literal(31), z.literal(47)]),
  arm: z.enum(['solo-one', 'M/C3', 'N']),
  status: z.enum(['enabled', 'benchmark-only', 'reserved']),
  execution: z.enum(['offline-solo-one', 'benchmark-only', 'native-team-reserved']),
})

const questionSchema = z.strictObject({
  id: z.string().min(1),
  family: z.enum(['serial', 'parallel', 'counterexample']),
  sha256: shaSchema,
  clusterId: z.string().min(1),
})

const manifestSchema = z.strictObject({
  version: z.literal(FLASH_COMPARE_VERSION),
  phase: z.literal('exploratory-pilot'),
  model: z.strictObject({
    provider: z.literal(PROVIDER_ID),
    id: z.literal(FLASH_MODEL),
    api: z.literal('openai-completions'),
    contextWindow: z.number().int().positive().nullable(),
  }),
  bankSha256: shaSchema,
  catalogSha256: shaSchema,
  registrationSha256: shaSchema,
  catalogCheckedAt: isoDate,
  questions: z.array(questionSchema).length(4),
  families: flashCompareRecipeSchema.shape.families,
  repeats: flashCompareRecipeSchema.shape.repeats,
  orderSeed: z.literal(20261226),
  injection: flashCompareRecipeSchema.shape.injection,
  limits: flashCompareRecipeSchema.shape.limits,
  armBindings: flashCompareRecipeSchema.shape.arms,
  cells: z.array(cellSchema).length(36),
  price: z.strictObject({
    source: z.literal('live-readonly-catalog'),
    tokenRates: rates,
    catalogFree: z.boolean(),
    fixedPerRequestMicroUsd: z.null(),
    tokenRateUpperBoundMicroUsdPerRequest: z.number().int().nonnegative(),
    costClaimsAllowed: z.literal(false),
  }),
  issuedModelCalls: z.literal(0),
  costClaimsAllowed: z.literal(false),
})

export type FlashCompareManifest = z.infer<typeof manifestSchema>

export const FLASH_COMPARE_RECIPE: FlashCompareRecipe = {
  version: FLASH_COMPARE_VERSION,
  phase: 'exploratory-pilot',
  provider: PROVIDER_ID,
  model: FLASH_MODEL,
  arms: {
    'solo-one': { status: 'enabled', execution: 'offline-solo-one', protocol: 'read-submit-json-v1', tools: [] },
    'M/C3': { status: 'benchmark-only', execution: 'benchmark-only', layout: 'C3',
      protocol: 'mesh-command-core-v1', tools: ['query', 'contact', 'record'] },
    N: { status: 'reserved', execution: 'native-team-reserved', protocol: 'dsh-native-team-v1',
      binding: 'same-question-and-repeat-cells' },
  },
  families: [...FLASH_FAMILIES],
  questionOrdinals: [0, 0, 0, 1],
  repeats: [...FLASH_REPEATS],
  orderSeed: 20261226,
  injection: { mode: 'external-time', atMs: 60_000, version: 'r2', maxLatenessMs: 1_000 },
  limits: {
    maxRequestsPerCell: 8, maxRetries: 0, maxInputTokens: 4_096, maxOutputTokens: 4_096,
    requestMs: 120_000, elapsedMs: 600_000, readBytes: 262_144, actionBytes: 16_384, globalConcurrency: 8,
  },
}

function assertRecipe(value: unknown): FlashCompareRecipe {
  return flashCompareRecipeSchema.parse(value)
}

// Prices can be fractional, unlike the integer-only model-command protocol.
function parseSnapshotJson(raw: string): unknown {
  const parsed = JSON.parse(raw) as unknown
  const objects: Set<string>[] = []
  for (const [token, colon] of raw.matchAll(/"(?:[^"\\]|\\.)*"(\s*:)?|[{}]/g)) {
    if (token === '{') objects.push(new Set())
    else if (token === '}') objects.pop()
    else if (colon) {
      const name = JSON.parse(token.slice(0, -colon.length)) as string
      const current = objects.at(-1)
      if (!current || current.has(name)) throw new Error('duplicate-json-key')
      current.add(name)
    }
  }
  return parsed
}

function readCatalogSnapshot(path: string) {
  const raw = readFileSync(path)
  const record = catalogRecordSchema.parse(parseSnapshotJson(raw.toString('utf8')))
  const matches = record.catalog.models.filter(row => row.id === FLASH_MODEL)
  if (matches.length !== 1 || matches[0].api !== 'openai-completions') throw new Error('Invalid Flash catalog route')
  return { record, model: matches[0], sha256: digest(raw) }
}

function selectedFixtures(fixtures: readonly Fixture[], recipe: FlashCompareRecipe) {
  return recipe.families.map((family, index) => {
    const matches = fixtures.filter(fixture => fixture.family === family)
    const fixture = matches[recipe.questionOrdinals[index]]
    if (!fixture) throw new Error('Taskbank does not contain the frozen question')
    return fixture
  })
}

/** Reconstruct the frozen selection from the verified private bank before exposing a brief. */
export function loadFlashFixtures(manifest: FlashCompareManifest, bank: string) {
  const loaded = loadTaskbank(bank, manifest.bankSha256)
  const fixtures = selectedFixtures(loaded.fixtures, FLASH_COMPARE_RECIPE)
  if (!isDeepStrictEqual(fixtures.map(register), manifest.questions)) {
    throw new Error('Flash comparison taskbank selection mismatch')
  }
  return fixtures
}

function shuffledArms(seed: number) {
  const next = randomStream(seed)
  const arms: ('solo-one' | 'M/C3' | 'N')[] = ['solo-one', 'M/C3', 'N']
  for (let index = arms.length - 1; index > 0; index--) {
    const target = Math.floor(next() * (index + 1))
    const value = arms[index]
    arms[index] = arms[target]!
    arms[target] = value
  }
  return arms
}

function buildCells(questions: readonly FlashCompareManifest['questions'][number][],
  repeats: readonly number[], orderSeed: number, bindings: FlashCompareManifest['armBindings']) {
  const arms = shuffledArms(orderSeed)
  return repeats.flatMap((seed, repeat) => questions.flatMap((question, questionIndex) => {
    const order = (repeat + questionIndex) % 2 ? arms.toReversed() : [...arms]
    return order.map(arm => ({
      questionId: question.id,
      questionSha256: question.sha256,
      family: question.family,
      clusterId: question.clusterId,
      seed: seed as 17 | 31 | 47,
      arm,
      status: bindings[arm].status,
      execution: bindings[arm].execution,
    }))
  }))
}

function tokenRateUpperBound(price: z.infer<typeof rates>, limits: FlashCompareRecipe['limits']) {
  const input = Math.max(price.input, price.cacheRead, price.cacheWrite)
  return Math.ceil(input * limits.maxInputTokens + price.output * limits.maxOutputTokens)
}

function registration(bank: string, catalog: string, questions: FlashCompareManifest['questions']) {
  return digest(JSON.stringify([bank, catalog, questions.map(q => [q.id, q.family, q.sha256, q.clusterId])]))
}

export function validateFlashCompareManifest(value: unknown): asserts value is FlashCompareManifest {
  const manifest = manifestSchema.parse(value)
  if (!isDeepStrictEqual(manifest.families, FLASH_FAMILIES) ||
      !isDeepStrictEqual(manifest.repeats, FLASH_REPEATS) ||
      !isDeepStrictEqual(manifest.armBindings, FLASH_COMPARE_RECIPE.arms)) {
    throw new Error('Flash comparison protocol changed')
  }
  if (new Set(manifest.questions.map(question => question.id)).size !== manifest.questions.length ||
      new Set(manifest.questions.map(question => question.sha256)).size !== manifest.questions.length) {
    throw new Error('Duplicate flash comparison question')
  }
  if (manifest.questions.some((q, i) => q.family !== manifest.families[i] ||
      q.id !== q.family + '-' + q.sha256.slice(0, 24) || q.clusterId !== 'mesh-corpus-v1/' + q.family) ||
      manifest.registrationSha256 !== registration(manifest.bankSha256, manifest.catalogSha256, manifest.questions)) {
    throw new Error('Flash comparison registration changed')
  }
  const expected = buildCells(manifest.questions, manifest.repeats, manifest.orderSeed, manifest.armBindings)
  if (!isDeepStrictEqual(manifest.cells, expected)) throw new Error('Flash comparison cell binding changed')
  if (manifest.price.tokenRateUpperBoundMicroUsdPerRequest !== tokenRateUpperBound(manifest.price.tokenRates, manifest.limits)) {
    throw new Error('Flash comparison rate bound changed')
  }
}

export function freezeFlashCompare(input: {
  recipe: unknown
  bank: string
  bankSha256: string
  catalogFile: string
}) {
  const recipe = assertRecipe(input.recipe)
  const bank = loadTaskbank(input.bank, input.bankSha256)
  const catalog = readCatalogSnapshot(input.catalogFile)
  const fixtures = selectedFixtures(bank.fixtures, recipe)
  const questions = fixtures.map(fixture => {
    const entry = register(fixture)
    return { id: entry.id, family: entry.family, sha256: entry.sha256, clusterId: entry.clusterId }
  })
  const model = catalog.model
  const manifest: FlashCompareManifest = {
    version: FLASH_COMPARE_VERSION,
    phase: recipe.phase,
    model: {
      provider: catalog.record.provider,
      id: FLASH_MODEL,
      api: 'openai-completions',
      contextWindow: model.contextWindow ?? null,
    },
    bankSha256: input.bankSha256,
    catalogSha256: catalog.sha256,
    registrationSha256: registration(input.bankSha256, catalog.sha256, questions),
    catalogCheckedAt: catalog.record.checkedAt,
    questions,
    families: [...recipe.families],
    repeats: [...recipe.repeats],
    orderSeed: recipe.orderSeed,
    injection: recipe.injection,
    limits: recipe.limits,
    armBindings: recipe.arms,
    cells: [],
    price: {
      source: 'live-readonly-catalog',
      tokenRates: model.referenceCostPerMillion,
      catalogFree: model.catalogFree,
      fixedPerRequestMicroUsd: null,
      tokenRateUpperBoundMicroUsdPerRequest: tokenRateUpperBound(model.referenceCostPerMillion, recipe.limits),
      costClaimsAllowed: false,
    },
    issuedModelCalls: 0,
    costClaimsAllowed: false,
  }
  manifest.cells = buildCells(manifest.questions, manifest.repeats, manifest.orderSeed, manifest.armBindings)
  validateFlashCompareManifest(manifest)
  const encoded = JSON.stringify(manifest)
  return {
    manifest,
    sha256: digest(encoded),
    summary: {
      version: FLASH_COMPARE_VERSION,
      questions: manifest.questions.length,
      clusters: new Set(manifest.questions.map(question => question.clusterId)).size,
      repeats: manifest.repeats.length,
      cells: manifest.cells.length,
      enabledCells: manifest.cells.filter(cell => cell.status === 'enabled').length,
      benchmarkOnlyCells: manifest.cells.filter(cell => cell.status === 'benchmark-only').length,
      reservedNativeTeamCells: manifest.cells.filter(cell => cell.status === 'reserved').length,
      issuedModelCalls: 0,
      catalogCheckedAt: manifest.catalogCheckedAt,
      catalogSha256: manifest.catalogSha256,
      tokenRateUpperBoundMicroUsdPerRequest: manifest.price.tokenRateUpperBoundMicroUsdPerRequest,
      costClaimsAllowed: false,
    },
  }
}

export function loadFlashCompareManifest(path: string, expectedSha256: string) {
  const raw = readFileSync(path)
  if (digest(raw) !== expectedSha256) throw new Error('Flash comparison manifest digest mismatch')
  const manifest = parseSnapshotJson(raw.toString('utf8'))
  validateFlashCompareManifest(manifest)
  return manifest
}

export function verifyFlashCompareCatalog(manifest: FlashCompareManifest, catalogFile: string) {
  validateFlashCompareManifest(manifest)
  const snapshot = readCatalogSnapshot(catalogFile)
  if (snapshot.sha256 !== manifest.catalogSha256 || snapshot.record.checkedAt !== manifest.catalogCheckedAt ||
      snapshot.model.api !== manifest.model.api ||
      (snapshot.model.contextWindow ?? null) !== manifest.model.contextWindow ||
      snapshot.model.catalogFree !== manifest.price.catalogFree ||
      !isDeepStrictEqual(snapshot.model.referenceCostPerMillion, manifest.price.tokenRates)) {
    throw new Error('Flash comparison catalog snapshot mismatch')
  }
}
