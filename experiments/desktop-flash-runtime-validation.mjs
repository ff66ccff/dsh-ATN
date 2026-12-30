import { createHash } from 'node:crypto'
import { createRequire } from 'node:module'
import { readdir, readFile, writeFile } from 'node:fs/promises'
import { join, relative, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const desktopDshRoot = process.env.DSH_DESKTOP_DSH_ROOT ?? 'D:/DeepSeekDesktop/resources/app.asar/dsh'
const profileName = process.env.DSH_PROFILE ?? 'desktop-flash'
const scratchHome = process.env.DSH_HOME ?? resolve('.tmp/desktop-flash/home')
const sourceProfile = process.env.DSH_SOURCE_PROFILE ?? 'C:/Users/66ccff/.dsh/profiles/desktop'
const reportPath = resolve(process.env.DSH_FLASH_REPORT ?? 'experiments/results/desktop-flash-runtime-validation-20261226.json')
const requestedProvider = 'dsh-opencode-go'
const requestedModel = 'deepseek-v4.1-flash'
const runtimeProvider = 'dsh-opencode-free'
const runtimeModel = 'deepseek-v4.1-flash-free'
const maxTokens = 32
const timeoutMs = 30_000
const startedAt = new Date().toISOString()
const startedClock = Date.now()

const req = createRequire(pathToFileURL(join(desktopDshRoot, 'package.json')))
const { runProfile } = req('@deepseek-ai/dsh/lib/profile-boot.js')
const { createLaunchEnvironmentSnapshot } = req('@deepseek-ai/dsh-launch-environment')
const dshLlm = req('@deepseek-ai/dsh-llm')

function stableError(error) {
  if (!error || typeof error !== 'object') return { name: 'unknown' }
  const name = typeof error.name === 'string' ? error.name : 'unknown'
  const code = typeof error.code === 'string' ? error.code : undefined
  const status = Number.isInteger(error.status) ? error.status : undefined
  return { name, ...(code === undefined ? {} : { code }), ...(status === undefined ? {} : { status }) }
}

async function hashProfileTree(root) {
  const hash = createHash('sha256')
  const files = []
  async function walk(directory) {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      if (entry.name === 'node_modules' || entry.name === '.plugin-manager' || entry.name.startsWith('.backup-')) continue
      const path = join(directory, entry.name)
      if (entry.isDirectory()) {
        await walk(path)
      } else if (entry.isFile()) {
        files.push(path)
      }
    }
  }
  await walk(root)
  files.sort()
  for (const path of files) {
    const relativePath = relative(root, path).replaceAll('\\', '/')
    const bytes = await readFile(path)
    hash.update(relativePath)
    hash.update('\0')
    hash.update(bytes)
    hash.update('\0')
  }
  return { sha256: hash.digest('hex'), files: files.length }
}

function safeToolNames(ctx) {
  try {
    const names = ctx.get('tools').names()
    return Array.isArray(names) ? names.filter((name) => /atn|preset|mesh|cce|vaf/i.test(name)).sort() : []
  } catch {
    return []
  }
}

function usageSummary(usage) {
  if (!usage || typeof usage !== 'object') return undefined
  const output = {}
  for (const key of ['inputTokens', 'outputTokens', 'totalTokens', 'cacheReadTokens', 'cacheWriteTokens', 'reasoningTokens']) {
    if (Number.isFinite(usage[key])) output[key] = usage[key]
  }
  return Object.keys(output).length === 0 ? undefined : output
}

let result
let sourceBefore
let sourceAfter
let callSummary = {
  attempted: false,
  requestedProvider,
  requestedModel,
  actualProvider: undefined,
  actualModel: undefined,
  responseSha256: undefined,
  responseCharacters: 0,
  usage: undefined,
  chunkTypes: [],
  finish: undefined,
  error: undefined
}
let mountSummary
try {
  sourceBefore = await hashProfileTree(sourceProfile)
  process.env.DSH_HOME = scratchHome
  result = await runProfile({
    profile: profileName,
    patchFiles: [],
    environment: createLaunchEnvironmentSnapshot([{ source: 'process', values: process.env }]),
    args: ['--no-open']
  })
  const { ctx, shutdown } = result
  const profileContext = ctx.get('profileContext')
  const llm = ctx.get('llm')
  const providers = llm.listProviders().map((row) => row.id).filter((id) => typeof id === 'string')
  const exactRouteAvailable = providers.includes(requestedProvider)
  const actualProvider = exactRouteAvailable ? requestedProvider : runtimeProvider
  const actualModel = exactRouteAvailable ? requestedModel : runtimeModel
  const startedBundles = Array.isArray(profileContext?.startedBundles) ? profileContext.startedBundles : []
  const pluginPackage = JSON.parse(await readFile(join(scratchHome, 'profiles', profileName, 'node_modules', 'dsh-atn', 'package.json'), 'utf8'))
  mountSummary = {
    profile: profileContext?.name,
    home: profileContext?.home,
    profileDir: profileContext?.dir,
    dshAtnStarted: startedBundles.includes('dsh-atn'),
    dshAtnVersion: pluginPackage?.version,
    dshOpencodeGoStarted: startedBundles.includes('dsh-opencode-go'),
    startedBundles,
    matchingToolNames: safeToolNames(ctx),
    exactRequestedRouteAvailable: exactRouteAvailable,
    runtimeProviderAliasUsed: !exactRouteAvailable,
    providerIds: providers
  }

  callSummary.actualProvider = actualProvider
  callSummary.actualModel = actualModel
  callSummary.attempted = true
  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(new Error('desktop-flash validation timeout')), timeoutMs)
  try {
    const prepared = await llm.prepareCall({
      provider: actualProvider,
      model: actualModel,
      maxTokens
    }, controller.signal)
    const userMessage = dshLlm.createUserMessage({
      content: [{ type: 'text', text: 'Reply with OK only.' }]
    })
    const options = {
      ...prepared.config,
      messages: [userMessage],
      tools: [],
      signal: controller.signal
    }
    const responseHash = createHash('sha256')
    for await (const chunk of prepared.stream(options)) {
      if (chunk && typeof chunk.type === 'string') callSummary.chunkTypes.push(chunk.type)
      if (chunk?.type === 'text-delta' && typeof chunk.text === 'string') {
        responseHash.update(chunk.text)
        callSummary.responseCharacters += chunk.text.length
      }
      if (chunk?.type === 'usage') callSummary.usage = usageSummary(chunk.usage)
      if (chunk?.type === 'finish') {
        callSummary.finish = { kind: chunk.reason?.kind }
        if (chunk.reason?.kind === 'error' && chunk.reason.failure) callSummary.finish.failure = stableError(chunk.reason.failure)
      }
    }
    callSummary.responseSha256 = responseHash.digest('hex')
  } catch (error) {
    callSummary.error = stableError(error)
  } finally {
    clearTimeout(timeout)
  }
  await shutdown.shutdown(0)
} catch (error) {
  callSummary.error ??= stableError(error)
  if (result?.shutdown) await result.shutdown.shutdown(0).catch(() => {})
} finally {
  try { sourceAfter = await hashProfileTree(sourceProfile) } catch (error) { sourceAfter = { error: stableError(error) } }
}

const completedAt = new Date().toISOString()
const success = callSummary.error === undefined && callSummary.responseCharacters > 0 && ['stop', 'max-tokens'].includes(callSummary.finish?.kind)
const report = {
  schemaVersion: 1,
  status: success ? 'passed' : 'failed',
  startedAt,
  completedAt,
  elapsedMs: Date.now() - startedClock,
  node: process.version,
  desktopDshRoot,
  profile: profileName,
  scratchHome,
  mount: mountSummary,
  request: {
    requestedProvider,
    requestedModel,
    actualProvider: callSummary.actualProvider,
    actualModel: callSummary.actualModel,
    maxTokens,
    timeoutMs,
    toolsExecuted: false,
    retriesRequested: false,
    preparationAndStreamCalls: 1
  },
  result: {
    success,
    responseSha256: callSummary.responseSha256,
    responseCharacters: callSummary.responseCharacters,
    usage: callSummary.usage,
    chunkTypes: [...new Set(callSummary.chunkTypes)],
    finish: callSummary.finish,
    error: callSummary.error
  },
  sourceProfile: {
    path: sourceProfile,
    before: sourceBefore,
    after: sourceAfter,
    unchanged: sourceBefore?.sha256 !== undefined && sourceAfter?.sha256 === sourceBefore.sha256
  },
  credentialHandling: 'DSH credential service only. No credential value was read into the report.'
}
await writeFile(reportPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8')
console.log(JSON.stringify({
  status: report.status,
  reportPath,
  elapsedMs: report.elapsedMs,
  dshAtnMounted: report.mount?.dshAtnStarted === true,
  actualProvider: report.request.actualProvider,
  actualModel: report.request.actualModel,
  responseSha256: report.result.responseSha256,
  usage: report.result.usage,
  sourceProfileUnchanged: report.sourceProfile.unchanged,
  error: report.result.error
}))
if (!success) process.exitCode = 1
