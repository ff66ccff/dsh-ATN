/**
 * Pure CCE budget decisions over a journal snapshot. Accepted commands are
 * appended by the journal; this module never mutates accounting state.
 *
 * @module dsh-atn/cce/budget
 */
import {
  CceError,
  type CceCommand,
  type CceErrorCode,
  type CceSnapshot,
  type Mission,
  type MissionId,
  type PrincipalId,
} from './protocol.ts'

export interface BudgetView {
  readonly missionId: MissionId
  readonly total: number
  readonly reserved: number
  readonly settled: number
  readonly unknown: number
  readonly available: number
}

export interface BudgetDecision {
  readonly allowed: boolean
  readonly reasonCode: CceErrorCode | null
  readonly view: BudgetView
}

type ReserveCommand = Extract<CceCommand, { type: 'budget.reserve' }>
type SettleCommand = Extract<CceCommand, { type: 'budget.settle' }>

function own<T>(record: Readonly<Record<string, T>>, key: string): T | undefined {
  return Object.hasOwn(record, key) ? record[key] : undefined
}

/**
 * Pure admission stage. The journal resolves commandId idempotency before this
 * ledger is consulted; the snapshot contains no command history.
 */
export class BudgetLedger {
  constructor(private readonly snapshot: CceSnapshot) {}

  private requireMission(missionId: MissionId): Mission {
    const mission = own(this.snapshot.missions, missionId)
    if (!mission) throw new CceError('unknown-resource', 'Unknown mission')
    return mission
  }

  private viewFor(mission: Mission): BudgetView {
    let reserved = 0
    let settled = 0
    let unknown = 0
    for (const reservation of Object.values(this.snapshot.budget)) {
      if (reservation.missionId !== mission.id) continue
      if (reservation.state === 'reserved') reserved += reservation.amount
      else if (reservation.state === 'unknown') unknown += reservation.amount
      else if (reservation.state === 'settled') {
        if (reservation.usage?.amount === undefined) {
          throw new CceError('usage-unknown', 'Settled reservation is missing usage amount')
        }
        settled += reservation.usage.amount
      }
    }
    return {
      missionId: mission.id,
      total: mission.budget,
      reserved,
      settled,
      unknown,
      available: mission.budget - reserved - settled - unknown,
    }
  }

  view(missionId: MissionId): BudgetView {
    return this.viewFor(this.requireMission(missionId))
  }

  decideReserve(command: ReserveCommand, _actor: PrincipalId): BudgetDecision {
    const mission = this.requireMission(command.missionId)
    const view = this.viewFor(mission)
    const live = mission.status === 'open' || mission.status === 'executing' || mission.status === 'verifying'
    if (!live) return { allowed: false, reasonCode: 'invalid-transition', view }
    if (command.amount > view.available) return { allowed: false, reasonCode: 'budget-exceeded', view }
    return { allowed: true, reasonCode: null, view }
  }

  decideSettle(command: SettleCommand, actor: PrincipalId): BudgetDecision {
    const reservation = own(this.snapshot.budget, command.reservationId)
    if (!reservation) throw new CceError('unknown-resource', 'Unknown budget reservation')
    const view = this.viewFor(this.requireMission(reservation.missionId))
    const principal = own(this.snapshot.principals, actor)
    if (!principal) return { allowed: false, reasonCode: 'not-live-principal', view }
    if (principal.kind !== 'human' && principal.kind !== 'service') {
      return { allowed: false, reasonCode: 'invalid-request', view }
    }
    if (reservation.state !== 'reserved') return { allowed: false, reasonCode: 'invalid-transition', view }
    if (command.outcome !== 'unknown' && command.usage?.amount === undefined) {
      return { allowed: false, reasonCode: 'usage-unknown', view }
    }
    return { allowed: true, reasonCode: null, view }
  }
}
