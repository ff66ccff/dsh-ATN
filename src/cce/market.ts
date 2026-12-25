/**
 * Pure CCE static-DAG market decisions over a journal snapshot. Accepted
 * commands are appended by the journal; this module never mutates market state.
 *
 * @module dsh-atn/cce/market
 */
import {
  CceError,
  commandSchema,
  type CceCommand,
  type CceSnapshot,
  type Contract,
  type MissionId,
  type MissionStatus,
  type PrincipalId,
} from './protocol.ts'

type ClaimCommand = Extract<CceCommand, { type: 'contract.claim' }>
type SubmitCommand = Extract<CceCommand, { type: 'contract.submit' }>

const terminalMissions = new Set<MissionStatus>(['settled', 'failed', 'cancelled'])

function own<T>(record: Readonly<Record<string, T>>, key: string): T | undefined {
  return Object.hasOwn(record, key) ? record[key] : undefined
}

function compareContracts(left: Contract, right: Contract): number {
  if (left.deadlineAt !== right.deadlineAt) return left.deadlineAt - right.deadlineAt
  return left.id < right.id ? -1 : left.id > right.id ? 1 : 0
}

function assertHostTime(at: number): void {
  if (!Number.isInteger(at) || at < 0) {
    throw new CceError('invalid-request', 'Invalid market host time')
  }
}

function parseClaim(command: ClaimCommand): ClaimCommand {
  const parsed = commandSchema.safeParse(command)
  if (!parsed.success || parsed.data.type !== 'contract.claim') {
    throw new CceError('invalid-request', 'Invalid contract claim command')
  }
  return parsed.data
}

function parseSubmit(command: SubmitCommand): SubmitCommand {
  const parsed = commandSchema.safeParse(command)
  if (!parsed.success || parsed.data.type !== 'contract.submit') {
    throw new CceError('invalid-request', 'Invalid contract submit command')
  }
  return parsed.data
}

export class Market {
  constructor(private readonly snapshot: CceSnapshot) {}

  private requireContract(command: ClaimCommand | SubmitCommand): Contract {
    const contract = own(this.snapshot.contracts, command.contractId)
    if (!contract) throw new CceError('unknown-resource', 'Unknown contract')
    if (contract.missionId !== command.missionId) {
      throw new CceError('invalid-transition', 'Contract belongs to another mission')
    }
    return contract
  }

  private dependenciesSatisfied(contract: Contract): boolean {
    return contract.dependsOn.every((dependencyId) => {
      const dependency = own(this.snapshot.contracts, dependencyId)
      return dependency?.status === 'accepted' || dependency?.status === 'settled'
    })
  }

  readyContracts(missionId: MissionId): readonly Contract[] {
    const mission = own(this.snapshot.missions, missionId)
    if (!mission) throw new CceError('unknown-resource', 'Unknown mission')
    if (terminalMissions.has(mission.status)) return []
    return Object.values(this.snapshot.contracts)
      .filter((contract) => contract.missionId === missionId
        && contract.status === 'open'
        && this.dependenciesSatisfied(contract))
      .sort(compareContracts)
  }

  decideClaim(command: ClaimCommand, _actor: PrincipalId): Contract {
    const value = parseClaim(command)
    const contract = this.requireContract(value)
    if (!this.dependenciesSatisfied(contract)) {
      throw new CceError('invalid-transition', 'Contract dependencies are not accepted or settled')
    }
    if (contract.status === 'open') return contract
    if (contract.status === 'leased' && contract.lease) {
      if (contract.lease.expiresAt <= value.at) return contract
      throw new CceError('already-claimed', 'Contract already has an unexpired lease')
    }
    throw new CceError('invalid-transition', 'Contract is not open or expired-leased')
  }

  decideSubmit(command: SubmitCommand, actor: PrincipalId): Contract {
    const value = parseSubmit(command)
    const contract = this.requireContract(value)
    if (contract.status !== 'leased' || !contract.lease || contract.lease.principal !== actor) {
      throw new CceError('invalid-transition', 'Actor is not the current lease holder')
    }
    if (contract.lease.expiresAt <= value.at) {
      throw new CceError('lease-expired', 'Contract lease has expired')
    }
    return contract
  }

  expiredLeases(at: number): readonly Contract[] {
    assertHostTime(at)
    return Object.values(this.snapshot.contracts)
      .filter((contract) => contract.status === 'leased'
        && contract.lease !== undefined
        && contract.lease.expiresAt <= at)
      .sort(compareContracts)
  }
}
