/** React-free owner-only VAF Remote read source with bounded serial polling. */
import type { VafClient } from './transport.ts'
import type { VafEvent, VafSnapshot, VafWorkflowView } from './types.ts'
import { isVafEndpointPermissionDenied } from './permission.ts'

export interface VafSnapshotSourceState {
  readonly snapshot?: VafSnapshot
  readonly events?: readonly VafEvent[]
  readonly workflows?: readonly VafWorkflowView[]
  readonly loading: boolean
  readonly stale: boolean
  readonly error?: unknown
  readonly permissionDenied: boolean
  readonly partial: boolean
}

export interface VafPollScheduler {
  readonly schedule: (callback: () => void, delayMs: number) => unknown
  readonly cancel: (handle: unknown) => void
}

export interface VafSnapshotSourceOptions {
  readonly sessionId: string
  readonly client: Pick<VafClient, 'snapshot' | 'events' | 'workflows'>
  readonly pollIntervalMs?: number
  readonly maxEvents?: number
  readonly scheduler?: VafPollScheduler
}

export interface VafSnapshotSource {
  readonly getState: () => Readonly<VafSnapshotSourceState>
  readonly subscribe: (listener: () => void) => () => void
  readonly start: () => void
  readonly stop: () => void
  readonly retry: () => Promise<void>
  readonly poll: () => Promise<void>
  readonly deny: (error: unknown) => void
  readonly setSession: (sessionId: string) => void
  readonly dispose: () => void
}

const defaultScheduler: VafPollScheduler = {
  schedule: (callback, delayMs) => setTimeout(callback, delayMs),
  cancel: handle => clearTimeout(handle as ReturnType<typeof setTimeout>),
}

const defaultPollIntervalMs = 1_000
const defaultMaxEvents = 100

function initialState(loading = false): VafSnapshotSourceState {
  return { loading, stale: false, permissionDenied: false, partial: false }
}

export function createVafSnapshotSource(options: VafSnapshotSourceOptions): VafSnapshotSource {
  let sessionId = options.sessionId
  let state = initialState()
  let active = false
  let disposed = false
  let generation = 0
  let cursor = 0
  let cursorInitialized = false
  let controller: AbortController | undefined
  let inFlight: Promise<void> | undefined
  let queuedRefresh: { promise: Promise<void>; resolve: () => void; reject: (error: unknown) => void } | undefined
  let timer: unknown
  const listeners = new Set<() => void>()
  const scheduler = options.scheduler ?? defaultScheduler
  const pollIntervalMs = options.pollIntervalMs ?? defaultPollIntervalMs
  const maxEvents = Math.max(1, Math.floor(options.maxEvents ?? defaultMaxEvents))

  const emit = () => { for (const listener of [...listeners]) listener() }
  const update = (patch: Partial<VafSnapshotSourceState>) => {
    const entries = Object.entries(patch)
    if (entries.every(([key, value]) => Object.is(state[key as keyof VafSnapshotSourceState], value))) return
    state = { ...state, ...patch }
    emit()
  }
  const clearTimer = () => {
    if (timer === undefined) return
    scheduler.cancel(timer)
    timer = undefined
  }
  const invalidate = () => {
    generation++
    controller?.abort()
    controller = undefined
    inFlight = undefined
    const queued = queuedRefresh
    queuedRefresh = undefined
    queued?.resolve()
    clearTimer()
  }
  const isCurrent = (id: number, signal: AbortSignal) => !disposed && id === generation && !signal.aborted
  const schedule = () => {
    if (!active || disposed || state.permissionDenied || timer !== undefined) return
    timer = scheduler.schedule(() => {
      timer = undefined
      if (!state.permissionDenied) void begin(true)
    }, pollIntervalMs)
  }
  const fail = (error: unknown, endpoint: string, id: number, signal: AbortSignal): boolean => {
    if (!isCurrent(id, signal)) return false
    if (isVafEndpointPermissionDenied(error, endpoint)) {
      cursor = 0
      cursorInitialized = false
      clearTimer()
      update({
        snapshot: undefined, events: undefined, workflows: undefined,
        loading: false, stale: false, error, permissionDenied: true, partial: false,
      })
      return true
    }
    update({
      loading: false,
      stale: state.snapshot !== undefined,
      error,
      permissionDenied: state.permissionDenied,
      partial: false,
    })
    return false
  }
  const applySnapshot = (snapshot: VafSnapshot) => {
    if (!cursorInitialized) {
      cursor = snapshot.eventCount
      cursorInitialized = true
    }
    update({ snapshot, permissionDenied: false, partial: false })
  }

  async function execute(id: number, signal: AbortSignal): Promise<void> {
    let snapshot: VafSnapshot
    try {
      snapshot = await options.client.snapshot(sessionId, signal)
    } catch (error) {
      fail(error, 'vaf/snapshot', id, signal)
      return
    }
    if (!isCurrent(id, signal)) return
    applySnapshot(snapshot)

    let received: readonly VafEvent[]
    try {
      received = await options.client.events(sessionId, cursor, signal)
    } catch (error) {
      fail(error, 'vaf/events', id, signal)
      return
    }
    if (!isCurrent(id, signal)) return
    update({ events: [...state.events ?? [], ...received].slice(-maxEvents) })
    let lagged = false
    if (received.length > 0) {
      cursor += received.length
      update({ stale: true })
      let refreshed: VafSnapshot
      try {
        refreshed = await options.client.snapshot(sessionId, signal)
      } catch (error) {
        fail(error, 'vaf/snapshot', id, signal)
        return
      }
      if (!isCurrent(id, signal)) return
      applySnapshot(refreshed)
      while (cursor < refreshed.eventCount) {
        let catchUp: readonly VafEvent[]
        try {
          catchUp = await options.client.events(sessionId, cursor, signal)
        } catch (error) {
          fail(error, 'vaf/events', id, signal)
          return
        }
        if (!isCurrent(id, signal)) return
        update({ events: [...state.events ?? [], ...catchUp].slice(-maxEvents), stale: true })
        if (catchUp.length === 0) break
        cursor += catchUp.length
      }
      lagged = cursor !== refreshed.eventCount
    }

    try {
      const workflows = await options.client.workflows(sessionId, signal)
      if (!isCurrent(id, signal)) return
      update({ workflows })
    } catch (error) {
      fail(error, 'vaf/workflows', id, signal)
      return
    }
    if (!isCurrent(id, signal)) return
    update({ loading: false, stale: lagged || state.snapshot?.eventCount !== cursor, error: undefined, permissionDenied: false, partial: false })
  }

  function begin(refreshHost: boolean): Promise<void> {
    if (inFlight !== undefined) {
      if (!refreshHost) return inFlight
      if (queuedRefresh !== undefined) return queuedRefresh.promise
      let resolve!: () => void
      let reject!: (error: unknown) => void
      const promise = new Promise<void>((res, rej) => { resolve = res; reject = rej })
      queuedRefresh = { promise, resolve, reject }
      return promise
    }
    if (!active || disposed) return Promise.resolve()
    clearTimer()
    const current = new AbortController()
    const id = ++generation
    controller = current
    update({
      loading: true,
      stale: state.snapshot !== undefined || state.stale,
      error: state.permissionDenied ? state.error : undefined,
    })
    const operation = execute(id, current.signal).finally(() => {
      if (id !== generation || disposed) return
      inFlight = undefined
      controller = undefined
      const queued = queuedRefresh
      if (queued === undefined) {
        schedule()
      } else {
        queuedRefresh = undefined
        void begin(true).then(queued.resolve, queued.reject)
      }
    })
    inFlight = operation
    return operation
  }

  return {
    getState: () => state,
    subscribe(listener) {
      if (disposed) return () => {}
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    start() {
      if (disposed || active) return
      active = true
      update({ loading: true, stale: state.snapshot !== undefined || state.stale })
      void begin(true)
    },
    stop() {
      if (!active || disposed) return
      active = false
      invalidate()
      update({ loading: false, stale: state.snapshot !== undefined })
    },
    retry() {
      if (!active || disposed) return Promise.resolve()
      return begin(true)
    },
    poll() {
      if (state.permissionDenied) return Promise.resolve()
      return begin(true)
    },
    deny(error) {
      if (disposed) return
      invalidate()
      cursor = 0
      cursorInitialized = false
      update({
        snapshot: undefined, events: undefined, workflows: undefined,
        loading: false, stale: false, error, permissionDenied: true, partial: false,
      })
    },
    setSession(nextSessionId) {
      if (nextSessionId === sessionId || disposed) return
      const resume = active
      invalidate()
      sessionId = nextSessionId
      cursor = 0
      cursorInitialized = false
      state = initialState(resume)
      emit()
      if (resume) void begin(true)
    },
    dispose() {
      if (disposed) return
      active = false
      invalidate()
      disposed = true
      listeners.clear()
    },
  }
}