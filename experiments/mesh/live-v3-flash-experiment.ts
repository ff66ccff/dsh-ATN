/** Desktop-only opt-in adapter. Invocations are separate so discovery can never spend quota. */
import { AsyncLocalStorage } from 'node:async_hooks'
import { execFileSync, spawnSync } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import {
  copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync,
  readdirSync, realpathSync, rmSync, writeFileSync,
} from 'node:fs'
import { createRequire, syncBuiltinESMExports } from 'node:module'
import { homedir } from 'node:os'
import { basename, dirname, join, relative, resolve } from 'node:path'
import type LlmRuntime from '@deepseek-ai/dsh-llm'
import type { GenerateOptions, ReasoningEffortId, TokenUsage } from '@deepseek-ai/dsh-llm'

export type Runtime = Pick<LlmRuntime, 'listProviders' | 'listModels' | 'resolveModelInfo' | 'prepareCall'>
export type Route = { provider: string, model: string }
type Model = { providerId: string, modelId: string, displayName: string,
  limits: { contextWindow?: number, defaultMaxTokens?: number } }
const go = 'dsh-opencode-go'
const paidBase = 'https://opencode.ai/inference/go/v1'
const paidChat = 'https://opencode.ai/inference/go/openai/v1/chat/completions'
const isPaidHY = (r: Route) => r.provider === go && /^(?:hy4-flash|hy-?4\.1-flash)$/.test(r.model)
const positive = (x?: number) => Number.isSafeInteger(x) && x! > 0 ? x : undefined

export async function catalog(llm: Runtime) {
  const rows: Model[] = []
  for (const { id } of llm.listProviders()) {
    if (id !== go) continue
    for (const m of await llm.listModels(id)) {
      if (m.provider !== id || !/^[\w./:-]{1,100}$/.test(m.id)) throw Error('unexpected-model')
      if (/-free$/i.test(m.id) || /\bfree\b/i.test(m.name)) continue
      const info = await llm.resolveModelInfo(id, m.id, AbortSignal.timeout(5000)).catch(() => undefined)
      rows.push({ providerId: id, modelId: m.id, displayName: m.name, limits: {
        contextWindow: positive(info?.context?.contextWindow), defaultMaxTokens: positive(info?.defaultMaxTokens),
      } })
    }
  }
  return rows
}

export function chooseRoute(rows: Model[]): Route | null {
  const matches = rows.filter(m => isPaidHY({ provider: m.providerId, model: m.modelId }) &&
    !/\bfree\b/i.test(m.displayName) &&
    (m.modelId !== 'hy4-flash' || /^hy\s*4\.1 flash$/i.test(m.displayName)))
  return matches.length === 1 ? { provider: go, model: matches[0].modelId } : null
}

export type Ledger = { U: number, H: number | null, W: number | null, O: number, totalTokens: number }
// Desktop 0.4.1 TokenUsage already excludes cache reads/writes from inputTokens.
export function ledger(u?: TokenUsage): Ledger | null {
  if (!u) return null
  const { inputTokens: U, outputTokens: O, cacheReadTokens: H, cacheWriteTokens: W, totalTokens } = u
  const sum = U + O + (H ?? 0) + (W ?? 0)
  const complete = H !== undefined && W !== undefined
  const total = totalTokens ?? (complete ? sum : undefined)
  if (!total || ![U, O, H ?? 0, W ?? 0, sum, total, u.reasoningTokens ?? 0].every(n => Number.isSafeInteger(n) && n >= 0) ||
    sum > total || (complete && sum !== total) || (u.reasoningTokens ?? 0) > O) return null
  return { U, H: H ?? null, W: W ?? null, O, totalTokens: total }
}

// Only the host supplies checks. A skipped cell has no score or denominator.
export function scoreCell<T>(artifact: T, checks: readonly ((artifact: T) => boolean)[], calls: readonly (Ledger | null)[]) {
  if (!calls.length) return null
  const Y = checks.filter(check => {
    try { return check(artifact) === true } catch { return false }
  }).length
  function sum(key: keyof Ledger) {
    let n = 0
    for (const call of calls) {
      const value = call?.[key]
      if (value == null) return null
      n += value
    }
    return n
  }
  const U = sum('U'), H = sum('H'), W = sum('W'), O = sum('O'), totalTokens = sum('totalTokens')
  const input = U !== null && H !== null && W !== null ? U + H + W : null
  return { Y, U, H, W, O, totalTokens, hitShare: input && H !== null ? H / input : null,
    yPerMillion: totalTokens ? 1e6 * Y / totalTokens : null }
}

// Compare only the public endpoint. Never inspect headers or payloads.
export function onePost(send: typeof fetch, marker?: string | null) {
  const gate = {
    status: null as number | null, sent: 0, blocked: 0,
    fetch: (async (input, init) => {
      const method = init?.method ?? (input instanceof Request ? input.method : 'GET')
      const url = input instanceof Request ? input.url : String(input)
      if (method === 'GET' && url === paidBase + '/models') return send(input, { ...init, redirect: 'error' })
      if (method.toUpperCase() !== 'POST' || url !== paidChat) {
        if (method.toUpperCase() === 'POST') gate.blocked++
        throw Error('endpoint-denied')
      }
      if (marker === null || gate.sent) { gate.blocked++; throw Error('replay-blocked') }
      if (marker) {
        try { writeFileSync(marker, '', { flag: 'wx' }) }
        catch { writeFileSync(marker + '.blocked', '1'); throw Error('replay-blocked') }
      }
      gate.sent++
      const response = await send(input, { ...init, redirect: 'error' })
      gate.status = response.status
      if (marker) writeFileSync(marker, String(response.status))
      return response
    }) as typeof fetch,
  }
  return gate
}

function failure(error: unknown) {
  const f = error as { code?: string, status?: number }
  return { code: typeof f?.code === 'string' &&
    /^(FREE_QUOTA|RATE_LIMIT|TIMEOUT|SERVER|NETWORK|MISSING_CREDENTIAL|UNAUTHORIZED|EMPTY_RESPONSE|ABORTED)$/.test(f.code)
    ? f.code : 'ERROR',
    status: positive(f?.status) ?? null }
}

const user = (text: string): GenerateOptions['messages'][number] => ({ role: 'user', content: [{ type: 'text', text }] })
export async function exchange(llm: Runtime, route: Route, maxTokens: number, messages: GenerateOptions['messages'],
  tools: GenerateOptions['tools'], signal: AbortSignal, reasoningEffort?: ReasoningEffortId) {
  if (!isPaidHY(route) || maxTokens > 1024) throw Error('paid-hy-required')
  const prepared = await llm.prepareCall({ ...route, maxTokens, ...(reasoningEffort ? { reasoningEffort } : {}) }, signal)
  signal.throwIfAborted()
  const c = prepared.config
  if (c.model !== route.model || c.provider !== route.provider || c.maxTokens !== maxTokens) throw Error('route-drift')
  let text = '', delta = '', finish = '', code: string | null = null, status: number | null = null
  let usage: Ledger | null = null
  for await (const chunk of prepared.stream({ ...c, messages, tools, signal })) {
    signal.throwIfAborted()
    if (finish) throw Error('after-finish')
    if (chunk.type === 'text-delta') delta += chunk.text
    if (chunk.type === 'block-end' && chunk.block.type === 'text') text += chunk.block.text
    if (chunk.type === 'usage') usage = ledger(chunk.usage)
    if (chunk.type === 'finish') {
      finish = chunk.reason.kind
      if (chunk.reason.kind === 'error') ({ code, status } = failure(chunk.reason.failure))
    }
  }
  return { text: text || delta, finish: finish || 'missing', usage, code, status,
    effort: c.reasoningEffort ?? null }
}

// Install before loading Desktop so even a cached fetch observes the current allowance.
const dispatch = new AsyncLocalStorage<ReturnType<typeof onePost>>()
const transport = globalThis.fetch
function restrictTransport() {
  const closed = onePost(transport, null)
  globalThis.fetch = ((...args) => (dispatch.getStore() ?? closed).fetch(...args)) as typeof fetch
  const cp: typeof import('node:child_process') = createRequire(import.meta.url)('node:child_process')
  cp.spawn = new Proxy(cp.spawn, {
    apply(target, self, args) {
      if (Array.isArray(args[1]) && args[1].some((arg: string) => /free-http-worker\.js$/i.test(arg))) {
        throw Error('free-worker-denied')
      }
      return Reflect.apply(target, self, args)
    },
  })
  syncBuiltinESMExports()
}

export async function guarded<T>(timeoutMs: number, run: (signal: AbortSignal) => Promise<T>) {
  const marker = process.argv[2] === '--child' ? join(root, randomUUID() + '.http') : undefined
  const gate = onePost(transport, marker)
  const counts = () => ({ posts: gate.sent, blocked: gate.blocked, status: gate.status })
  const signal = AbortSignal.timeout(timeoutMs)
  const started = performance.now()
  try {
    const timeout = new Promise<never>((_, reject) =>
      signal.addEventListener('abort', () => reject(Error('timeout')), { once: true }))
    const result = await Promise.race([dispatch.run(gate, run, signal), timeout])
    return { result, code: null, ...counts(), ms: Math.round(performance.now() - started) }
  } catch (error) {
    const f = failure(error)
    const seen = counts()
    return { result: null, ...seen, status: seen.status ?? f.status, code: signal.aborted ? 'TIMEOUT' : f.code,
      ms: Math.round(performance.now() - started) }
  }
}

export async function probe(llm: Runtime, route: Route) {
  if (!isPaidHY(route)) throw Error('paid-hy-required')
  const { result, status, code, ...counts } = await guarded(45000, signal =>
    exchange(llm, route, 64, [user('Reply with OK only.')], [], signal))
  return { ...route, ...counts, maxTokens: 64, timeoutMs: 45000, status: status ?? result?.status ?? null,
    code: code ?? result?.code ?? null, finish: result?.finish ?? 'error', usage: result?.usage ?? null,
    sane: result?.text.trim() === 'OK', reply: result?.text.trim() === 'OK' ? 'OK' : null,
    characters: result?.text.length ?? 0, effort: result?.effort ?? null }
}

export function canRunPaired(smoke: Awaited<ReturnType<typeof probe>>) {
  const exact = smoke.reply === 'OK' && smoke.characters === 2 && smoke.sane
  return isPaidHY(smoke) && !!smoke.usage && smoke.status === 200 && smoke.posts === 1 && smoke.blocked === 0 &&
    !smoke.code && exact && smoke.maxTokens === 64 && (smoke.finish === 'stop' ||
      (smoke.finish === 'max-tokens' && smoke.usage.O === smoke.maxTokens))
}

const desktop = 'D:/DeepSeekDesktop'
const root = resolve(import.meta.dirname, '../../.artifacts/mesh/live-v3-flash-paid')
const dshHome = join(homedir(), '.dsh')
const source = join(dshHome, 'profiles/desktop')
const storeName = '.credentials.yaml'

export function scratchProfile(home?: string) {
  if (!home || !/^scratch-[a-zA-Z0-9]{6}$/.test(basename(home)) || dirname(home) !== root ||
    realpathSync(home) !== home) throw Error('scratch-home-required')
  const dir = join(home, 'profiles/desktop')
  if (realpathSync(dir) !== dir) throw Error('scratch-profile-required')
  return dir
}

// Include backups and installed modules. Hash link text, never follow links.
function treeHash() {
  const hash = createHash('sha256')
  let files = 0, links = 0
  function walk(dir: string) {
    for (const e of readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name < b.name ? -1 : 1)) {
      const file = join(dir, e.name)
      hash.update(relative(source, file).replaceAll('\\', '/') + '\0')
      if (e.isSymbolicLink()) { links++; hash.update('link\0' + readlinkSync(file)) }
      else if (e.isDirectory()) { hash.update('dir\0'); walk(file) }
      else if (e.isFile()) { files++; hash.update('file\0').update(readFileSync(file)) }
      else throw Error('unsupported-entry')
      hash.update('\0')
    }
  }
  walk(source)
  const entries = readdirSync(dshHome, { withFileTypes: true }).map(e => (e.isDirectory() ? 'd:' : 'f:') + e.name).sort()
  return { sha256: hash.digest('hex'), files, links, homeEntries: entries.length,
    homeLayout: createHash('sha256').update(JSON.stringify(entries)).digest('hex') }
}

// No secret-bearing environment or settings are projected into experiment data.
function isolatedEnv(scratch: string) {
  const env: NodeJS.ProcessEnv = {}
  for (const k of ['SystemRoot', 'WINDIR', 'ComSpec', 'PATH', 'PATHEXT', 'SystemDrive']) env[k] = process.env[k]
  return { ...env, DSH_HOME: scratch, ELECTRON_RUN_AS_NODE: '1', HOME: scratch, USERPROFILE: scratch,
    APPDATA: scratch, LOCALAPPDATA: scratch, TEMP: scratch, TMP: scratch, MESH_NODE: process.execPath }
}

function mount(scratch: string) {
  const store = join(dshHome, storeName)
  if (!lstatSync(store, { throwIfNoEntry: false })?.isFile()) throw Error('missing DSH_HOME/.credentials.yaml')
  // Restrict the directory before Windows copies the opaque file. Only DSH opens it.
  execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
    '$sid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value; ' +
    'icacls.exe . /inheritance:r /grant:r ("*" + $sid + ":(OI)(CI)F"); exit $LASTEXITCODE'],
  { cwd: scratch, stdio: 'ignore', windowsHide: true })
  copyTree(source, join(scratch, 'profiles/desktop'))
  copyFileSync(store, join(scratch, storeName))
}

function copyTree(from: string, to: string) {
  mkdirSync(to, { recursive: true })
  for (const e of readdirSync(from, { withFileTypes: true })) {
    if (e.name.startsWith('.backup-') || e.name === '.plugin-manager' || e.isSymbolicLink()) continue
    const src = join(from, e.name), dest = join(to, e.name)
    if (e.isDirectory()) copyTree(src, dest)
    if (e.isFile()) copyFileSync(src, dest)
  }
}

const save = (name: string, value: unknown) => writeFileSync(join(root, name + '.json'), JSON.stringify(value, null, 2) + '\n')
const load = (name: string) => JSON.parse(readFileSync(join(root, name + '.json'), 'utf8'))
async function child(mode: string) {
  const dir = scratchProfile(process.env.DSH_HOME)
  if (!['catalog', 'smoke', 'run-live'].includes(mode)) throw Error('unknown-mode')
  restrictTransport()
  const req = createRequire(join(desktop, 'resources/app.asar/dsh/package.json'))
  const { runProfile } = req('@deepseek-ai/dsh/lib/profile-boot.js')
  const { createLaunchEnvironmentSnapshot } = req('@deepseek-ai/dsh-launch-environment')
  const boot = await runProfile({ profile: 'desktop', patchFiles: [], args: ['--no-open'],
    environment: createLaunchEnvironmentSnapshot([{ source: 'process', values: process.env }]) })
  try {
    const profile = boot.ctx.get('profileContext')
    if (resolve(profile.dir) !== dir || !profile.startedBundles.includes(go)) {
      save(mode, { error: 'mount', isolated: resolve(profile.dir) === dir,
        mounted: profile.startedBundles.includes(go) })
      throw Error('mount')
    }
    const llm: Runtime = boot.ctx.get('llm')
    // The Go adapter registers asynchronously once the native service resolves its account.
    for (let i = 0; i < 50 && !llm.listProviders().some(p => p.id === go); i++) {
      await new Promise(resolve => setTimeout(resolve, 100))
    }
    const models = await catalog(llm)
    const route = chooseRoute(models)
    const providers = llm.listProviders().map(p => p.id).filter(id => id === go)
    const meta = { node: process.version, mounted: true, isolated: true, providers, models, route }
    if (mode === 'catalog') {
      const error = !providers.length ? 'paid-provider-unavailable: check DSH_HOME/.credentials.yaml and profiles/desktop/cordis.patch.yml'
        : !route ? 'no-unambiguous-paid-HY-4.1-Flash' : null
      save(mode, { ...meta, inferenceCalls: 0, error })
      return
    }
    if (!route || JSON.stringify(route) !== JSON.stringify(load('catalog').route)) throw Error('catalog-drift')
    if (mode === 'smoke') {
      writeFileSync(join(root, 'smoke.lock'), '', { flag: 'wx' })
      save(mode, await probe(llm, route))
    } else {
      const smoke = load('smoke')
      if (!canRunPaired(smoke) || smoke.provider !== route.provider || smoke.model !== route.model ||
        !load('smoke-hashes').unchanged) throw Error('smoke-required')
      const { runPaired } = await import('./live-v3-flash-paired.ts')
      writeFileSync(join(root, 'run-live.lock'), '', { flag: 'wx' })
      save(mode, await runPaired(llm, smoke, join(process.env.DSH_HOME!, 'corpus'), cells => save('progress', cells)))
    }
  } finally { await boot.shutdown.shutdown(0) }
}

async function main(mode: string) {
  if (!['catalog', 'smoke', 'run-live'].includes(mode)) throw Error('expected --catalog, --smoke or --run-live')
  mkdirSync(root, { recursive: true })
  if (realpathSync(root) !== root) throw Error('unsafe-artifacts')
  if (existsSync(join(root, mode + '.lock'))) throw Error('already-attempted')
  if (mode === 'run-live' && !canRunPaired(load('smoke'))) throw Error('smoke-required')
  const before = treeHash()
  save(mode + '-before', before)
  const scratch = mkdtempSync(join(root, 'scratch-'))
  try {
    mount(scratch)
    const childProcess = spawnSync(join(desktop, 'DeepSeek Harness.exe'),
      ['--import', 'tsx/esm', import.meta.filename, '--child', mode], {
        cwd: resolve(import.meta.dirname, '../..'), windowsHide: true, stdio: 'ignore',
        timeout: mode === 'run-live' ? 2100000 : 120000,
        env: isolatedEnv(scratch),
      })
    console.log({ mode, exit: childProcess.status, signal: childProcess.signal })
    if (childProcess.status !== 0 || !existsSync(join(root, mode + '.json'))) { process.exitCode = 1; return }
    const record = load(mode)
    console.log(JSON.stringify(mode === 'run-live' ? record.totals : record))
    if (record.error || record.complete === false || (mode === 'smoke' && !canRunPaired(record))) process.exitCode = 2
  } finally {
    if (dirname(realpathSync(scratch)) === realpathSync(root)) rmSync(scratch, { recursive: true, maxRetries: 5 })
    const after = treeHash()
    const unchanged = before.sha256 === after.sha256 && before.homeLayout === after.homeLayout
    save(mode + '-hashes', { before, after, unchanged })
    console.log({ before, after, unchanged })
    if (!unchanged) throw Error('profile-changed')
  }
}
async function cli() {
  if (process.argv[2] === '--child') {
    try { await child(process.argv[3]); process.exit(0) }
    catch (error) { save('failure', failure(error)); process.exit(1) }
  } else await main(process.argv[2]?.slice(2))
}

if (import.meta.main) void cli()
