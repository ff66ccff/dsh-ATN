/** Desktop-only opt-in adapter. Invocations are separate so discovery can never spend quota. */
import { spawnSync } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import {
  copyFileSync, createReadStream, existsSync, mkdirSync, mkdtempSync, readFileSync,
  readdirSync, realpathSync, rmSync, writeFileSync,
} from 'node:fs'
import { createRequire } from 'node:module'
import { homedir } from 'node:os'
import { basename, dirname, join, relative, resolve } from 'node:path'
import { finished } from 'node:stream/promises'
import type LlmRuntime from '@deepseek-ai/dsh-llm'
import type { GenerateOptions, TokenUsage } from '@deepseek-ai/dsh-llm'

export type Runtime = Pick<LlmRuntime, 'listProviders' | 'listModels' | 'resolveModelInfo' | 'prepareCall'>
type Route = { provider: string, model: string }
type Model = { providerId: string, modelId: string, displayName: string,
  limits: { contextWindow?: number, defaultMaxTokens?: number } }
const go = 'dsh-opencode-go'
const free = 'dsh-opencode-free'
const positive = (x?: number) => Number.isSafeInteger(x) && x! > 0 ? x : undefined

export async function catalog(llm: Runtime) {
  const rows: Model[] = []
  for (const { id } of llm.listProviders()) {
    if (id !== go && id !== free) continue
    for (const m of await llm.listModels(id)) {
      if (m.provider !== id || !/^[\w./:-]{1,100}$/.test(m.id)) throw Error('unexpected-model')
      const info = await llm.resolveModelInfo(id, m.id, AbortSignal.timeout(5000)).catch(() => undefined)
      rows.push({ providerId: id, modelId: m.id, displayName: m.name, limits: {
        contextWindow: positive(info?.context?.contextWindow), defaultMaxTokens: positive(info?.defaultMaxTokens),
      } })
    }
  }
  return rows
}

export function chooseRoute(rows: Model[]): Route | null {
  for (const name of ['hy', 'hunyuan', 'deepseek', '']) {
    for (const provider of [go, free]) {
      const match = rows.filter(m => m.providerId === provider && (
        m.modelId.toLowerCase().replace(/-free$/, '').replace(/[-_ .]/g, '').replace('v41', '41') === name + '41flash' ||
        (name === 'hy' && /^hy4-flash(-free)?$/.test(m.modelId) && /^hy4\.1 flash( free)?$/i.test(m.displayName))))
      if (match.length === 1) return { provider, model: match[0].modelId }
      if (match.length > 1) return null
    }
  }
  return null
}

type Ledger = { U: number, H: number | null, W: number | null, O: number, totalTokens: number }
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

// Never inspect headers, URL, request body or response body. A second transport attempt is denied.
export function onePost(send: typeof fetch, marker?: string | null) {
  const gate = {
    status: null as number | null, sent: 0, blocked: 0,
    fetch: (async (input, init) => {
      const method = init?.method ?? (input instanceof Request ? input.method : 'GET')
      if (method.toUpperCase() !== 'POST') return send(input, init)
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
  return { code: typeof f?.code === 'string' && /^[A-Z][A-Z0-9_]{1,39}$/.test(f.code) ? f.code : 'ERROR',
    status: positive(f?.status) ?? null }
}

const user = (text: string): GenerateOptions['messages'][number] => ({ role: 'user', content: [{ type: 'text', text }] })
async function exchange(llm: Runtime, route: Route, maxTokens: number, messages: GenerateOptions['messages'],
  tools: GenerateOptions['tools'], signal: AbortSignal) {
  const prepared = await llm.prepareCall({ ...route, maxTokens }, signal)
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

// The Free adapter executes fetch in a separate bundled Bun worker. Preload this same
// guard there without editing the plugin or looking at its IPC payload.
let activeMarker: string | undefined
if (process.versions.bun && process.env.MESH_POST_MARKER) {
  const marker = process.env.MESH_POST_MARKER
  globalThis.fetch = onePost(globalThis.fetch, marker === 'disabled' ? null : marker).fetch
}
async function watchFreeWorker() {
  const cp: typeof import('node:child_process') = createRequire(import.meta.url)('node:child_process')
  cp.spawn = new Proxy(cp.spawn, {
    apply(target, self, args) {
      const [, argv, options] = args
      if (Array.isArray(argv) && /[/\\]free-http-worker\.js$/.test(argv.at(-1))) {
        args[1] = ['--preload', import.meta.filename, ...argv]
        args[2] = { ...options, env: { ...options.env, MESH_POST_MARKER: activeMarker ?? 'disabled' } }
      }
      return Reflect.apply(target, self, args)
    },
  })
  const { syncBuiltinESMExports } = await import('node:module')
  syncBuiltinESMExports()
}

async function guarded<T>(timeoutMs: number, run: (signal: AbortSignal) => Promise<T>) {
  const original = globalThis.fetch
  const marker = process.argv[2] === '--child' ? join(root, randomUUID() + '.http') : undefined
  activeMarker = marker
  const gate = onePost(original, marker)
  function counts() {
    if (marker && existsSync(marker)) return { posts: 1, blocked: gate.blocked + Number(existsSync(marker + '.blocked')),
      status: Number(readFileSync(marker, 'utf8')) || null }
    return { posts: gate.sent, blocked: gate.blocked, status: gate.status }
  }
  globalThis.fetch = gate.fetch
  const signal = AbortSignal.timeout(timeoutMs)
  const started = performance.now()
  try {
    const timeout = new Promise<never>((_, reject) =>
      signal.addEventListener('abort', () => reject(Error('timeout')), { once: true }))
    const result = await Promise.race([run(signal), timeout])
    return { result, code: null, ...counts(), ms: Math.round(performance.now() - started) }
  } catch (error) {
    const f = failure(error)
    const seen = counts()
    return { result: null, ...seen, status: seen.status ?? f.status, code: signal.aborted ? 'TIMEOUT' : f.code,
      ms: Math.round(performance.now() - started) }
  } finally { activeMarker = undefined; globalThis.fetch = original }
}

export async function probe(llm: Runtime, route: Route) {
  const { result, status, code, ...counts } = await guarded(45000, signal =>
    exchange(llm, route, 64, [user('Reply with OK only.')], [], signal))
  return { ...route, ...counts, maxTokens: 64, timeoutMs: 45000, status: status ?? result?.status ?? null,
    code: code ?? result?.code ?? null, finish: result?.finish ?? 'error', usage: result?.usage ?? null,
    sane: result?.text.trim() === 'OK', characters: result?.text.length ?? 0, effort: result?.effort ?? null }
}

export function canRunPaired(smoke: Awaited<ReturnType<typeof probe>>) {
  return smoke.status === 200 && smoke.posts === 1 && smoke.blocked === 0 && !smoke.code &&
    smoke.finish === 'stop' && smoke.sane
}

const desktop = 'D:/DeepSeekDesktop'
const root = resolve(import.meta.dirname, '../../.artifacts/mesh/live-v3-flash')
const source = join(homedir(), '.dsh/profiles/desktop')

export function scratchProfile(home?: string) {
  if (!home || !/^scratch-[a-zA-Z0-9]{6}$/.test(basename(home)) || dirname(home) !== root ||
    realpathSync(home) !== home) throw Error('scratch-home-required')
  const dir = join(home, 'profiles/desktop')
  if (realpathSync(dir) !== dir) throw Error('scratch-profile-required')
  return dir
}

// Same sort, path separators, framing and exclusions as desktop-flash-runtime-validation.mjs.
// Opaque file streams go straight to SHA-256. No file content is parsed or returned.
async function treeHash() {
  const hash = createHash('sha256')
  const paths: string[] = []
  function walk(dir: string) {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      if (e.name === 'node_modules' || e.name === '.plugin-manager' || e.name.startsWith('.backup-')) continue
      const file = join(dir, e.name)
      if (e.isDirectory()) walk(file)
      if (e.isFile()) paths.push(file)
    }
  }
  walk(source)
  for (const file of paths.sort()) {
    hash.update(relative(source, file).replaceAll('\\', '/') + '\0')
    const stream = createReadStream(file)
    stream.pipe(hash, { end: false })
    await finished(stream)
    hash.update('\0')
  }
  return { sha256: hash.digest('hex'), files: paths.length }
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
  if (mode !== 'catalog' && mode !== 'smoke') throw Error('unknown-mode')
  if (mode !== 'catalog') await watchFreeWorker()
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
    const models = await catalog(llm)
    const route = chooseRoute(models)
    const providers = llm.listProviders().map(p => p.id).filter(id => id === go || id === free)
    const meta = { node: process.version, mounted: true, isolated: true, providers, models, route }
    if (mode === 'catalog') { save(mode, { ...meta, inferenceCalls: 0 }); return }
    if (!route || JSON.stringify(route) !== JSON.stringify(load('catalog').route)) throw Error('catalog-drift')
    writeFileSync(join(root, 'smoke.lock'), '', { flag: 'wx' })
    save(mode, await probe(llm, route))
  } finally { await boot.shutdown.shutdown(0) }
}

async function main(mode: string) {
  if (!['catalog', 'smoke'].includes(mode)) throw Error('expected --catalog or --smoke')
  mkdirSync(root, { recursive: true })
  if (realpathSync(root) !== root) throw Error('unsafe-artifacts')
  if (mode === 'smoke' && existsSync(join(root, 'smoke.lock'))) throw Error('smoke-already-attempted')
  const before = await treeHash()
  save(mode + '-before', before)
  const scratch = mkdtempSync(join(root, 'scratch-'))
  try {
    copyTree(source, join(scratch, 'profiles/desktop'))
    const childProcess = spawnSync(join(desktop, 'DeepSeek Harness.exe'),
      ['--import', 'tsx/esm', import.meta.filename, '--child', mode], {
        cwd: resolve(import.meta.dirname, '../..'), windowsHide: true, stdio: 'ignore', timeout: 100000,
        env: { ...process.env, DSH_HOME: scratch, ELECTRON_RUN_AS_NODE: '1' },
      })
    console.log({ mode, exit: childProcess.status, signal: childProcess.signal })
    if (childProcess.status !== 0 || !existsSync(join(root, mode + '.json'))) { process.exitCode = 1; return }
    const record = load(mode)
    console.log(JSON.stringify(record))
    if (mode === 'smoke' && !canRunPaired(record)) process.exitCode = 2
  } finally {
    if (dirname(realpathSync(scratch)) === realpathSync(root)) rmSync(scratch, { recursive: true, maxRetries: 5 })
    const after = await treeHash()
    const unchanged = before.sha256 === after.sha256
    save(mode + '-hashes', { before, after, unchanged })
    console.log({ before, after, unchanged })
    if (!unchanged) throw Error('profile-changed')
  }
}
if (import.meta.main) {
  if (process.argv[2] === '--child') {
    try { await child(process.argv[3]); process.exit(0) }
    catch (error) { save('failure', failure(error)); process.exit(1) }
  } else await main(process.argv[2]?.slice(2))
}
