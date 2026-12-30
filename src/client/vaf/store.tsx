/** React lifecycle and controls around the owner-only VAF Remote snapshot source. */
import { useEffect, useSyncExternalStore } from 'react'
import type { VafViewProps } from './VafView.tsx'
import type { MissionInput } from './types.ts'
import type { VafClient } from './transport.ts'
import { isVafEndpointPermissionDenied } from './permission.ts'
import {
  createVafSnapshotSource,
  type VafSnapshotSource,
  type VafSnapshotSourceOptions,
  type VafSnapshotSourceState,
} from './snapshot-source.ts'

export interface VafStoreOptions extends VafSnapshotSourceOptions {
  readonly client: VafClient
}

export interface VafApprovalPending {
  readonly missionId: string
  readonly proposalId: string
}

export interface VafStoreState extends VafSnapshotSourceState {
  readonly actionPending: boolean
  readonly actionError?: unknown
  readonly pendingApproval?: VafApprovalPending
  readonly pendingMissionId?: string
}

export interface VafStore {
  readonly getState: () => Readonly<VafStoreState>
  readonly getServerSnapshot: () => Readonly<VafStoreState>
  readonly subscribe: (listener: () => void) => () => void
  readonly acquire: () => () => void
  readonly retry: () => Promise<void>
  readonly poll: () => Promise<void>
  readonly setSession: (sessionId: string) => void
  readonly createMission: (mission: MissionInput) => Promise<void>
  readonly pause: (missionId: string) => Promise<void>
  readonly cancel: (missionId: string) => Promise<void>
  readonly retryMission: (missionId: string) => Promise<void>
  readonly approve: (missionId: string, proposalId: string) => Promise<void>
  readonly dispose: () => void
}

export function createVafStore(options: VafStoreOptions): VafStore {
  const source: VafSnapshotSource = createVafSnapshotSource(options)
  let state: VafStoreState = { ...source.getState(), loading: true, actionPending: false }
  let sessionId = options.sessionId
  let consumers = 0
  let disposed = false
  let actionGeneration = 0
  let actionController: AbortController | undefined
  const listeners = new Set<() => void>()

  const emit = () => { for (const listener of [...listeners]) listener() }
  const update = (patch: Partial<VafStoreState>) => {
    state = { ...state, ...patch }
    emit()
  }
  const unsubscribeSource = source.subscribe(() => {
    if (disposed) return
    state = {
      ...source.getState(),
      actionPending: state.actionPending,
      actionError: state.actionError,
      pendingApproval: state.pendingApproval,
      pendingMissionId: state.pendingMissionId,
    }
    emit()
  })
  const isCurrentAction = (id: number) => !disposed && id === actionGeneration

  async function runAction(
    endpoint: string,
    operation: (signal: AbortSignal) => Promise<unknown>,
    requiresSnapshot = true,
    pendingApproval?: VafApprovalPending,
    pendingMissionId?: string,
  ): Promise<void> {
    if (disposed || consumers === 0 || state.actionPending || state.loading || state.stale || state.partial
      || state.error !== undefined || state.permissionDenied || (requiresSnapshot && state.snapshot === undefined)) return
    const id = ++actionGeneration
    const current = new AbortController()
    actionController = current
    update({ actionPending: true, actionError: undefined, pendingApproval, pendingMissionId })
    try {
      await operation(current.signal)
    } catch (error) {
      if (!isCurrentAction(id)) return
      if (isVafEndpointPermissionDenied(error, endpoint)) source.deny(error)
      update({ actionPending: false, actionError: error, pendingApproval: undefined, pendingMissionId: undefined })
      return
    }
    if (!isCurrentAction(id)) return
    try {
      await source.retry()
    } finally {
      if (isCurrentAction(id)) {
        actionController = undefined
        update({ actionPending: false, pendingApproval: undefined, pendingMissionId: undefined })
      }
    }
  }

  const store: VafStore = {
    getState: () => state,
    getServerSnapshot: () => state,
    subscribe(listener) {
      if (disposed) return () => {}
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    acquire() {
      if (disposed) return () => {}
      consumers++
      if (consumers === 1) source.start()
      let released = false
      return () => {
        if (released || disposed) return
        released = true
        consumers--
        if (consumers === 0) source.stop()
      }
    },
    retry() {
      if (disposed) return Promise.resolve()
      update({ actionError: undefined })
      return source.retry()
    },
    poll: () => source.poll(),
    setSession(nextSessionId) {
      if (disposed || nextSessionId === sessionId) return
      actionGeneration++
      actionController?.abort()
      actionController = undefined
      sessionId = nextSessionId
      source.setSession(nextSessionId)
      state = { ...source.getState(), loading: true, actionPending: false, actionError: undefined }
      emit()
    },
    createMission: mission => runAction('vaf/create-mission', signal => options.client.createMission(sessionId, mission, signal), false, undefined, mission.missionId),
    pause: missionId => runAction('vaf/pause', signal => options.client.pause(sessionId, missionId, signal), true, undefined, missionId),
    cancel: missionId => runAction('vaf/cancel', signal => options.client.cancel(sessionId, missionId, signal), true, undefined, missionId),
    retryMission: missionId => runAction('vaf/retry', signal => options.client.retry(sessionId, missionId, signal), true, undefined, missionId),
    approve: (missionId, proposalId) => runAction('vaf/approve', signal => options.client.approve(sessionId, missionId, proposalId, signal), true, { missionId, proposalId }, missionId),
    dispose() {
      if (disposed) return
      disposed = true
      actionGeneration++
      actionController?.abort()
      actionController = undefined
      state = { loading: false, stale: false, permissionDenied: false, partial: false, actionPending: false }
      unsubscribeSource()
      source.dispose()
      listeners.clear()
    },
  }
  return store
}

export function useVafStore(store: VafStore): Readonly<VafStoreState> {
  const state = useSyncExternalStore(store.subscribe, store.getState, store.getServerSnapshot)
  useEffect(() => store.acquire(), [store])
  return state
}

/** The only presentation-facing data adapter; VafView never imports Host APIs. */
export function useVafViewProps(store: VafStore): VafViewProps {
  const state = useVafStore(store)
  return {
    snapshot: state.snapshot,
    workflows: state.workflows,
    events: state.events,
    loading: state.loading,
    stale: state.stale,
    error: state.error,
    permissionDenied: state.permissionDenied,
    partial: state.partial,
    actionPending: state.actionPending,
    actionError: state.actionError,
    pendingProposalId: state.pendingApproval?.proposalId,
    pendingMissionId: state.pendingMissionId,
    onRetry: store.retry,
    onCreateMission: store.createMission,
    onPause: store.pause,
    onCancel: store.cancel,
    onRetryMission: store.retryMission,
    onApprove: store.approve,
  }
}