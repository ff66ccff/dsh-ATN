/**
 * CCE model-step budget gate. Active Mission steps reserve one unit before
 * admission and settle through the host principal when the step closes.
 *
 * @module dsh-atn/cce/model-guard
 */
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { Session } from '@deepseek-ai/dsh-session'
import {
  CceError,
  commandId,
  principalId,
} from './protocol.ts'

/** Cordis plugin name. */
export const name = 'cce-model-guard'

/** The guard only needs the Session-scoped CCE service. */
export const inject = ['cce']

interface StepReservation {
  readonly key: string
  readonly agent: Agent
  readonly root: Session
  readonly reservationId: string
  readonly signal: AbortSignal
  readonly onAbort: () => void
  state: 'reserved' | 'settling' | 'settled' | 'failed'
  promise?: Promise<void>
}

function rootSession(ctx: Context, agent: Agent): Session {
  const subagents = ctx.get('subagents')
  return subagents === undefined ? agent.session : subagents.rootOf(agent).session
}

function stepKey(sessionId: string, turn: number, step: number): string {
  return `${sessionId}\u0000${turn}\u0000${step}`
}

/** Install the bootstrap and active-Mission budget gates on the real Agent loop. */
export function apply(ctx: Context): void {
  const reservations = new Map<string, StepReservation>()
  const bootstrapSessions = new Set<string>()

  const settle = (record: StepReservation, outcome: 'completed' | 'unknown'): Promise<void> => {
    if (record.state !== 'reserved') return record.promise ?? Promise.resolve()
    record.state = 'settling'
    record.signal.removeEventListener('abort', record.onAbort)
    const promise = (async () => {
      try {
        await ctx.cce.settle(record.agent, {
          type: 'budget.settle',
          id: commandId(`cce:step:${record.key}:settle`),
          at: 0,
          reservationId: record.reservationId,
          outcome,
          ...(outcome === 'completed' ? { usage: { amount: 1 } } : {}),
        }, principalId('host'))
        record.state = 'settled'
      } catch (error) {
        record.state = 'failed'
        ctx.logger.warn(`cce model-step settlement failed: ${error instanceof Error ? error.message : String(error)}`)
      } finally {
        if (reservations.get(record.key) === record) reservations.delete(record.key)
      }
    })()
    record.promise = promise
    return promise
  }

  ctx.on('agent/pre-step', async (payload, next) => {
    const decision = await next()
    if (decision.kind === 'reject') return decision

    const agent = payload.agent
    const root = rootSession(ctx, agent)
    try {
      await ctx.cce.ensureAgent(agent)
    } catch (error) {
      if (error instanceof CceError) return { kind: 'reject' }
      throw error
    }
    const mission = ctx.cce.activeMission(root)
    if (mission === undefined) {
      if (bootstrapSessions.has(root.id)) return { kind: 'reject' }
      bootstrapSessions.add(root.id)
      return decision
    }

    const key = stepKey(agent.session.id, payload.turn, payload.step)
    if (reservations.has(key)) return decision
    let reservationId: string
    try {
      const admission = await ctx.cce.admit(agent, {
        type: 'budget.reserve',
        id: commandId(`cce:step:${key}:reserve`),
        at: 0,
        missionId: mission.id,
        amount: 1,
      })
      reservationId = `reservation-${admission.event.id}`
    } catch (error) {
      if (error instanceof CceError) return { kind: 'reject' }
      throw error
    }

    const record: StepReservation = {
      key,
      agent,
      root,
      reservationId,
      signal: payload.signal,
      onAbort: () => { void settle(record, 'unknown') },
      state: 'reserved',
    }
    reservations.set(key, record)
    payload.signal.addEventListener('abort', record.onAbort, { once: true })
    if (payload.signal.aborted) {
      void settle(record, 'unknown')
      return { kind: 'reject' }
    }
    return decision
  })

  ctx.on('session/event', (session, event) => {
    if (event.type !== 'step/end') return
    const record = reservations.get(stepKey(session.id, event.data.turn, event.data.step))
    if (record === undefined) return
    // Agent errors are reported just after step/end in the same loop stack.
    // Defer one microtask so an error/abort can conservatively settle unknown.
    queueMicrotask(() => { void settle(record, 'completed') })
  })

  ctx.on('agent/error', ({ agent, turn, step }) => {
    const record = reservations.get(stepKey(agent.session.id, turn, step))
    if (record !== undefined) void settle(record, 'unknown')
  })

  ctx.on('agent/disposed', ({ agent }) => {
    for (const record of reservations.values()) {
      if (record.agent === agent) void settle(record, 'unknown')
    }
  })

  ctx.on('session/disposed', session => {
    for (const record of [...reservations.values()]) {
      if (record.root === session) void settle(record, 'unknown')
    }
    bootstrapSessions.delete(session.id)
  })

  ctx.effect(() => async () => {
    const pending = [...reservations.values()].map(record => settle(record, 'unknown'))
    await Promise.allSettled(pending)
  }, 'cce-model-guard')
}
