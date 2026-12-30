/** Shared CCE read store. One instance can serve the header fallback and sidebar. */
import { useEffect, useSyncExternalStore } from 'react'
import { emptySnapshot, type CceEvent, type CceSnapshot } from '../../cce/protocol.ts'
import { CceView } from './CceView.tsx'
import type { CceTranslate } from './locales.ts'
import { isCcePermissionDenied } from './permission.ts'
import { applyCceEvent } from './projection.ts'

export { isCcePermissionDenied } from './permission.ts'

export interface CceStoreState {
  readonly snapshot?: CceSnapshot
  readonly loading: boolean
  readonly stale: boolean
  readonly error?: string
  readonly permissionDenied: boolean
  readonly initialized: boolean
}

export type CceSnapshotReader = (signal: AbortSignal) => Promise<CceSnapshot | undefined>
export type CceEventCursorReader = (cursor: number, signal: AbortSignal) => Promise<readonly CceEvent[]>

export interface CceStore {
  readonly getState: () => Readonly<CceStoreState>
  readonly getServerSnapshot: () => Readonly<CceStoreState>
  readonly subscribe: (listener: () => void) => () => void
  /** Acquire one active consumer. The final release aborts reads but retains a stale snapshot. */
  readonly acquire: () => () => void
  readonly retry: () => void
  /** Apply an authorized incremental/push snapshot and invalidate older reads. */
  readonly applySnapshot: (snapshot: CceSnapshot) => void
  readonly markStale: () => void
  readonly dispose: () => void
}

const eventPollMs = 1_000

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

export function createCceStore(readSnapshot: CceSnapshotReader, readEvents?: CceEventCursorReader): CceStore {
  let state: CceStoreState = { loading: false, stale: false, permissionDenied: false, initialized: false }
  const listeners = new Set<() => void>()
  let consumers = 0
  let disposed = false
  let inFlight = false
  let request = 0
  let controller: AbortController | undefined
  let timer: ReturnType<typeof setTimeout> | undefined

  const emit = () => { for (const listener of [...listeners]) listener() }
  const update = (patch: Partial<CceStoreState>) => {
    state = { ...state, ...patch }
    emit()
  }
  const clearTimer = () => {
    if (timer !== undefined) clearTimeout(timer)
    timer = undefined
  }
  const cancel = () => {
    request++
    inFlight = false
    clearTimer()
    controller?.abort()
    controller = undefined
  }
  const isCurrent = (id: number, signal: AbortSignal) =>
    !disposed && id === request && !signal.aborted && consumers > 0
  const schedulePoll = () => {
    if (!readEvents || disposed || consumers === 0 || state.permissionDenied || timer !== undefined) return
    timer = setTimeout(() => {
      timer = undefined
      void pollEvents()
    }, eventPollMs)
  }

  async function pollEvents(): Promise<void> {
    const snapshot = state.snapshot
    if (disposed || consumers === 0 || inFlight || !readEvents || state.permissionDenied) return
    controller?.abort()
    const id = ++request
    const current = new AbortController()
    controller = current
    inFlight = true
    let events: readonly CceEvent[]
    try {
      events = await readEvents(snapshot?.eventCount ?? 0, current.signal)
    } catch (error) {
      if (!isCurrent(id, current.signal)) return
      inFlight = false
      const permissionDenied = isCcePermissionDenied(error)
      update({
        snapshot: permissionDenied ? undefined : state.snapshot,
        loading: false,
        stale: !permissionDenied && state.snapshot !== undefined,
        error: errorMessage(error),
        permissionDenied,
        initialized: true,
      })
      schedulePoll()
      return
    }
    if (!isCurrent(id, current.signal)) return
    let next = state.snapshot
    try {
      if (next === undefined && events.length > 0) next = emptySnapshot()
      if (next !== undefined) {
        for (const event of events) next = applyCceEvent(next, event)
      }
    } catch {
      if (!isCurrent(id, current.signal)) return
      inFlight = false
      void loadSnapshot(false)
      return
    }
    inFlight = false
    update({ snapshot: next, loading: false, stale: false, error: undefined, permissionDenied: false, initialized: true })
    schedulePoll()
  }

  async function loadSnapshot(pollImmediately = true): Promise<void> {
    if (disposed || consumers === 0 || inFlight) return
    clearTimer()
    controller?.abort()
    const id = ++request
    const current = new AbortController()
    controller = current
    inFlight = true
    update({ loading: true })
    try {
      const snapshot = await readSnapshot(current.signal)
      if (!isCurrent(id, current.signal)) return
      inFlight = false
      update({ snapshot, loading: false, stale: false, error: undefined, permissionDenied: false, initialized: true })
      if (pollImmediately) void pollEvents()
      else schedulePoll()
    } catch (error) {
      if (!isCurrent(id, current.signal)) return
      inFlight = false
      const permissionDenied = isCcePermissionDenied(error)
      update({
        snapshot: permissionDenied ? undefined : state.snapshot,
        loading: false,
        stale: !permissionDenied && state.snapshot !== undefined,
        error: errorMessage(error),
        permissionDenied,
        initialized: true,
      })
    }
  }

  const store: CceStore = {
    getState: () => state,
    getServerSnapshot: () => state,
    subscribe: listener => {
      if (disposed) return () => {}
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    acquire: () => {
      if (disposed) return () => {}
      consumers++
      if (consumers === 1) void loadSnapshot()
      let released = false
      return () => {
        if (released) return
        released = true
        consumers--
        if (consumers === 0) {
          cancel()
          update({ loading: false, stale: state.snapshot !== undefined })
        }
      }
    },
    retry: () => { if (consumers > 0) void loadSnapshot() },
    applySnapshot: snapshot => {
      if (disposed || state.permissionDenied) return
      cancel()
      update({ snapshot, loading: false, stale: false, error: undefined, permissionDenied: false, initialized: true })
      if (consumers > 0) void pollEvents()
    },
    markStale: () => { if (state.snapshot !== undefined) update({ stale: true }) },
    dispose: () => {
      if (disposed) return
      disposed = true
      consumers = 0
      cancel()
      listeners.clear()
    },
  }
  return store
}

export function useCceStore(store: CceStore, active = true): Readonly<CceStoreState> {
  const state = useSyncExternalStore(store.subscribe, store.getState, store.getServerSnapshot)
  useEffect(() => active ? store.acquire() : undefined, [store, active])
  return state
}

export interface CceStoreViewProps {
  readonly store: CceStore
  readonly active?: boolean
  readonly t?: CceTranslate
}

export function CceStoreView({ store, active = true, t }: CceStoreViewProps) {
  const state = useCceStore(store, active)
  return <CceView
    snapshot={state.snapshot}
    loading={state.loading || (active && !state.initialized)}
    stale={state.stale}
    error={state.error}
    permissionDenied={state.permissionDenied}
    onRetry={store.retry}
    t={t}
  />
}
