/**
 * Autonomous VAF Commonwealth runner.
 *
 * The runner composes the pure Market and Actor modules: claim, spawn/wake,
 * typed context delivery, artifact collection, verifier cascade, attestation,
 * retry, and durable terminalization. It never bypasses VafRuntime admission.
 *
 * @module dsh-atn/vaf/commonwealth
 */

import { Actor, type AgentPort, type AgentStartSpec } from './actor.ts'
import { compileContext, type CompiledContext, type ContextCandidate } from './context.ts'
import { Market } from './market.ts'
import {
  VafError,
  commandId,
  joinLabels,
  principalId,
  type ArtifactHash,
  type ArtifactMetadata,
  type Capability,
  type Contract,
  type ContractId,
  type LabelSet,
  type Mission,
  type MissionId,
  type PrincipalId,
  type VafCommand,
  type VafEvent,
} from './protocol.ts'
import type { VafRuntime } from './runtime.ts'

export interface VafAgentOptions {
  readonly provider?: string
  readonly model?: string
  readonly reasoningEffort?: string
  readonly maxTokens?: number
}

export interface VafContractContext {
  readonly kind: 'vaf.contract.context'
  readonly version: 1
  readonly missionId: MissionId
  readonly contractId: ContractId
  readonly attempt: number
  readonly parentId: string
  readonly agentOptions?: VafAgentOptions
  readonly context: CompiledContext
}

export interface VerifierRequest {
  readonly mission: Mission
  readonly contract: Contract
  readonly artifact: ArtifactMetadata
  readonly bytes: Uint8Array
  readonly attempt: number
  readonly context: CompiledContext
}

export interface VerifierVerdict {
  readonly accepted: boolean
  readonly reason?: string
  readonly labels?: LabelSet
}

export interface Verifier {
  readonly name: string
  readonly principal?: PrincipalId
  verify(request: VerifierRequest, signal: AbortSignal): Promise<VerifierVerdict>
}

export interface CommonwealthRunnerOptions {
  readonly now?: () => number
  readonly principal?: PrincipalId
  readonly leaseMs?: number
  readonly maxAttempts?: number
  readonly contextTokenBudget?: number
  readonly labels?: LabelSet
  readonly verifiers?: readonly Verifier[]
  readonly parentId?: string
  readonly agentOptions?: VafAgentOptions
  readonly killSwitch?: boolean
}

interface ActiveRun {
  readonly actor: Actor
  readonly principal: PrincipalId
  readonly contractId: ContractId
}

function own<T>(record: Readonly<Record<string, T>>, key: string): T | undefined {
  return Object.hasOwn(record, key) ? record[key] : undefined
}

function sameCapability(left: Capability, right: Capability): boolean {
  return JSON.stringify(left) === JSON.stringify(right)
}

/** Coordinates ready contracts through the broker and the hosted Actor fabric. */
export class CommonwealthRunner {
  readonly market: Market
  private readonly now: () => number
  private readonly principal: PrincipalId
  private readonly contextTokenBudget: number
  private readonly labels: LabelSet
  private readonly verifiers: readonly Verifier[]
  private readonly parentId: string
  private readonly agentOptions: VafAgentOptions | undefined
  private readonly active = new Map<ContractId, ActiveRun>()
  private readonly pumps = new Map<MissionId, Promise<void>>()
  private readonly errors = new Map<MissionId, unknown>()
  private readonly stopping = new Set<MissionId>()
  private killed: boolean
  private shutdownRequested = false

  constructor(
    private readonly runtime: VafRuntime,
    private readonly port: AgentPort,
    options: CommonwealthRunnerOptions = {},
  ) {
    this.now = options.now ?? Date.now
    this.principal = options.principal ?? principalId('host')
    this.contextTokenBudget = options.contextTokenBudget ?? 4_096
    this.labels = options.labels ?? { confidentiality: 0, integrity: 0 }
    this.verifiers = options.verifiers ?? []
    this.parentId = options.parentId ?? 'vaf-runner'
    this.agentOptions = options.agentOptions
    this.killed = options.killSwitch ?? false
    this.market = new Market(runtime, { leaseMs: options.leaseMs, maxAttempts: options.maxAttempts })
  }

  /** Commit Mission creation and immediately schedule autonomous ready work. */
  async createMission(command: Extract<VafCommand, { type: 'mission.create' }>, actor: PrincipalId): Promise<VafEvent> {
    const event = await this.runtime.commit(command, actor)
    this.kick(command.missionId)
    return event
  }

  /** Wait for the current autonomous pass; a later pass can resume expired retries. */
  async runUntilIdle(missionId: MissionId): Promise<void> {
    this.kick(missionId)
    const running = this.pumps.get(missionId)
    if (running !== undefined) await running
    const error = this.errors.get(missionId)
    if (error !== undefined) throw error
  }

  async pause(missionId: MissionId, actor: PrincipalId): Promise<void> {
    this.stopping.add(missionId)
    try {
      await this.ensureCapability(actor, 'mission.pause', missionId)
      await this.runtime.commit({ type: 'mission.pause', id: commandId('vaf:pause:' + missionId), at: this.hostTime(), missionId }, actor)
      await this.interruptMission(missionId, 'mission paused')
    } finally {
      this.stopping.delete(missionId)
    }
  }

  async cancel(missionId: MissionId, actor: PrincipalId): Promise<void> {
    this.stopping.add(missionId)
    try {
      await this.ensureCapability(actor, 'mission.cancel', missionId)
      await this.runtime.commit({ type: 'mission.cancel', id: commandId('vaf:cancel:' + missionId), at: this.hostTime(), missionId }, actor)
      await this.interruptMission(missionId, 'mission cancelled')
    } finally {
      this.stopping.delete(missionId)
    }
  }

  setKillSwitch(value: boolean): void {
    this.killed = value
    if (!value) return
    for (const missionId of new Set([...this.active.values()].map(run => this.runtime.view().contracts[run.contractId]?.missionId).filter((id): id is MissionId => id !== undefined))) {
      this.stopping.add(missionId)
      void this.interruptMission(missionId, 'kill switch')
    }
  }

  async shutdown(): Promise<void> {
    this.shutdownRequested = true
    this.setKillSwitch(true)
    await Promise.allSettled([...this.pumps.values()])
    const roots = [...this.active.values()].map(run => run.actor).filter(actor => actor.hasHostSession)
    this.active.clear()
    if (roots.length > 0) await this.port.drain(roots)
  }

  private hostTime(): number {
    const now = this.now()
    if (!Number.isInteger(now) || now < 0) throw new VafError('invalid-request', 'Invalid host time')
    return now
  }

  private kick(missionId: MissionId): void {
    if (this.shutdownRequested || this.pumps.has(missionId)) return
    const run = this.pumpMission(missionId).catch(error => { this.errors.set(missionId, error) }).finally(() => {
      if (this.pumps.get(missionId) === run) this.pumps.delete(missionId)
    })
    this.pumps.set(missionId, run)
  }

  private async pumpMission(missionId: MissionId): Promise<void> {
    this.errors.delete(missionId)
    while (!this.shutdownRequested && !this.killed) {
      const snapshot = this.runtime.view()
      const mission = own(snapshot.missions, missionId)
      if (mission === undefined) throw new VafError('unknown-resource', 'Unknown Mission')
      if (['paused', 'cancelled', 'failed', 'settled'].includes(mission.status) || this.stopping.has(missionId)) return
      this.market.sync()
      const now = this.hostTime()

      for (const expired of this.market.expiredLeases(now)) {
        if (expired.missionId !== missionId) continue
        const running = this.active.get(expired.id)
        if (running === undefined) continue
        await this.stopActor(running, 'lease expired')
        this.active.delete(expired.id)
        const decision = await this.market.failure({ contractId: expired.id, principal: running.principal, at: now })
        if (decision.outcome === 'exhausted') return
      }

      const expired = this.market.expiredLeases(now).filter(contract => contract.missionId === missionId && !this.active.has(contract.id))
      const ready = [...this.market.ready(missionId), ...expired].sort((left, right) => left.deadlineAt - right.deadlineAt || (left.id < right.id ? -1 : left.id > right.id ? 1 : 0))
      const contract = ready[0]
      if (contract === undefined) return
      await this.executeContract(contract)
    }
  }

  private async executeContract(contract: Contract): Promise<void> {
    const now = this.hostTime()
    const attempt = this.market.attempts(contract.id) + 1
    const actorId = 'vaf-agent:' + contract.missionId + ':' + contract.id + ':' + attempt
    const actorPrincipal = principalId(actorId)
    await this.ensurePrincipal(actorPrincipal, actorId)
    await this.ensureCapability(actorPrincipal, 'contract.claim', contract.id)
    await this.ensureCapability(actorPrincipal, 'contract.submit', contract.id)
    await this.ensureCapability(actorPrincipal, 'contract.fail', contract.id)
    await this.ensureCapability(actorPrincipal, 'budget.reserve', contract.id)
    await this.ensureCapability(this.principal, 'agent.spawn', contract.missionId)
    await this.ensureCapability(this.principal, 'agent.wake', contract.missionId)
    await this.ensureCapability(this.principal, 'attestation.issue', contract.id)
    await this.ensureCapability(this.principal, 'contract.fail', contract.id)

    const claimed = await this.market.claim({ contractId: contract.id, principal: actorPrincipal, at: now })
    let actor: Actor | undefined
    try {
      const context = await this.compileContractContext(claimed.contract, claimed.attempt)
      const payload: VafContractContext = {
        kind: 'vaf.contract.context', version: 1,
        missionId: claimed.contract.missionId, contractId: claimed.contract.id, attempt: claimed.attempt,
        parentId: this.parentId, context,
        ...(this.agentOptions === undefined ? {} : { agentOptions: this.agentOptions }),
      }
      await this.runtime.commit({
        type: 'agent.spawn', id: commandId('vaf:spawn:' + actorId), at: this.hostTime(),
        missionId: claimed.contract.missionId,
        payload: { ...payload, actorId },
      }, this.principal)
      const spec: AgentStartSpec = {
        actorId, missionId: claimed.contract.missionId, contractId: claimed.contract.id,
        principal: actorPrincipal, payload: { ...payload, actorId },
      }
      actor = new Actor(spec, this.port)
      await actor.start()
      this.active.set(contract.id, { actor, principal: actorPrincipal, contractId: contract.id })
      if (this.killed || this.stopping.has(contract.missionId)) {
        await this.stopActor(this.active.get(contract.id)!, 'run stopped')
        this.active.delete(contract.id)
        return
      }
      // startActivation receives the typed context as its initial prompt. Driving a
      // duplicate follow-up here would consume and bill an extra model step.
      await actor.pump()
      await actor.wait()
      if (this.killed || this.stopping.has(contract.missionId) || !this.isActive(contract.missionId)) {
        await this.stopActor(this.active.get(contract.id)!, 'run stopped')
        this.active.delete(contract.id)
        return
      }
      const submitted = this.submittedArtifact(contract.id)
      const artifactHash = submitted ?? this.latestArtifact(contract.id, actorPrincipal)
      if (artifactHash === undefined) throw new VafError('host-unavailable', 'Actor produced no Artifact')
      if (submitted === undefined) {
        await this.runtime.commit({
          type: 'contract.submit', id: commandId('vaf:runner-submit:' + actorId + ':' + artifactHash), at: this.hostTime(),
          missionId: contract.missionId, contractId: contract.id, artifactHash,
        }, actorPrincipal)
      }
      await this.verify(claimed.contract, claimed.attempt, artifactHash, context)
      await actor.drain()
      this.active.delete(contract.id)
    } catch (error) {
      if (actor !== undefined) {
        const running = this.active.get(contract.id)
        if (running !== undefined) await this.stopActor(running, 'actor failed')
        this.active.delete(contract.id)
      }
      if (this.killed || this.stopping.has(contract.missionId) || !this.isActive(contract.missionId)) return
      const current = this.runtime.view().contracts[contract.id]
      if (current?.status === 'submitted') throw error
      if (current?.status !== 'running') return
      const decision = await this.market.failure({ contractId: contract.id, principal: actorPrincipal, at: this.hostTime() })
      if (decision.outcome === 'waiting') return
      if (decision.outcome === 'exhausted') return
    }
  }

  private async compileContractContext(contract: Contract, attempt: number): Promise<CompiledContext> {
    void attempt
    const snapshot = this.runtime.view()
    const mission = own(snapshot.missions, contract.missionId)
    if (mission === undefined) throw new VafError('unknown-resource', 'Unknown Mission')
    const candidates: ContextCandidate[] = []
    for (const dependency of contract.dependsOn) {
      const attestation = Object.values(snapshot.attestations).find(row => row.contractId === dependency && row.verdict === 'accepted')
      if (attestation === undefined) continue
      await this.ensureCapability(this.principal, 'artifact.read', attestation.artifactHash)
      const read = await this.runtime.readArtifact({
        type: 'artifact.read', id: commandId('vaf:context-read:' + dependency + ':' + attestation.artifactHash + ':' + this.hostTime()),
        at: this.hostTime(), missionId: contract.missionId, artifactHash: attestation.artifactHash,
      }, this.principal)
      candidates.push({
        rootHash: attestation.artifactHash,
        closure: read.closure.map(item => ({ artifact: item.artifact, text: new TextDecoder().decode(item.bytes) })),
        relevance: 1,
        accepted: true,
      })
    }
    return compileContext({ mission, contract, labels: this.labels, tokenBudget: this.contextTokenBudget, candidates })
  }

  private async verify(contract: Contract, attempt: number, artifactHash: ArtifactHash, context: CompiledContext): Promise<void> {
    const snapshot = this.runtime.view()
    const mission = own(snapshot.missions, contract.missionId)
    const artifact = own(snapshot.artifacts, artifactHash)
    if (mission === undefined || artifact === undefined) throw new VafError('artifact-missing', 'Verification input is missing')
    const bytes = await this.runtime.artifacts.get(artifactHash)
    if (bytes === undefined || !this.runtime.artifacts.verify(artifactHash, bytes)) throw new VafError('artifact-missing', 'Verification bytes are missing')
    let labels = artifact.labels
    for (const verifier of this.verifiers) {
      const verdict = await verifier.verify({ mission, contract, artifact, bytes, attempt, context }, new AbortController().signal)
      labels = joinLabels(labels, verdict.labels ?? artifact.labels)
      if (!verdict.accepted) {
        const principal = verifier.principal ?? this.principal
        await this.ensurePrincipal(principal, verifier.name)
        await this.ensureCapability(principal, 'attestation.issue', artifactHash)
        await this.runtime.commit({
          type: 'attestation.issue', id: commandId('vaf:attest:' + contract.id + ':' + verifier.name + ':' + attempt), at: this.hostTime(),
          missionId: contract.missionId, contractId: contract.id, artifactHash, verdict: 'rejected', labels,
          expiresAt: this.hostTime() + 60_000,
        }, principal)
        return
      }
    }
    await this.ensureCapability(this.principal, 'attestation.issue', artifactHash)
    await this.runtime.commit({
      type: 'attestation.issue', id: commandId('vaf:attest:' + contract.id + ':accepted' + ':' + attempt), at: this.hostTime(),
      missionId: contract.missionId, contractId: contract.id, artifactHash, verdict: 'accepted', labels,
      expiresAt: this.hostTime() + 60_000,
    }, this.principal)
  }

  private submittedArtifact(contractId: ContractId): ArtifactHash | undefined {
    const events = [...this.runtime.events()].reverse()
    for (const event of events) {
      if (event.payload.type === 'contract.submit' && event.payload.contractId === contractId) return event.payload.artifactHash
    }
    return undefined
  }

  private latestArtifact(contractId: ContractId, producer: PrincipalId): ArtifactHash | undefined {
    const events = [...this.runtime.events()].reverse()
    for (const event of events) {
      if (event.payload.type === 'artifact.publish' && event.payload.contractId === contractId && event.actor === producer) {
        return event.payload.artifactHash
      }
    }
    return undefined
  }

  private renderPrompt(payload: VafContractContext): string {
    return [
      'You are a VAF Contract Actor.', payload.context.text, '',
      'Use vaf_publish to persist UTF-8 evidence, then vaf_submit with its SHA-256 hash.',
      'Use vaf_read for authorized dependency evidence and vaf_status for Mission state.',
    ].join('\n')
  }

  private isActive(missionId: MissionId): boolean {
    const mission = own(this.runtime.view().missions, missionId)
    return mission !== undefined && !['paused', 'cancelled', 'failed', 'settled'].includes(mission.status)
  }

  private async stopActor(run: ActiveRun, reason: string): Promise<void> {
    try { await run.actor.cancel({ principal: this.principal, reason }) } catch { /* host may already be gone */ }
  }

  private async interruptMission(missionId: MissionId, reason: string): Promise<void> {
    const runs = [...this.active.values()].filter(run => this.runtime.view().contracts[run.contractId]?.missionId === missionId)
    await Promise.allSettled(runs.map(async run => {
      await this.stopActor(run, reason)
      this.active.delete(run.contractId)
    }))
  }

  private async ensurePrincipal(principal: PrincipalId, displayName: string): Promise<void> {
    const existing = own(this.runtime.view().principals, principal)
    if (existing !== undefined) return
    await this.runtime.commit({
      type: 'principal.register', id: commandId('vaf:principal:' + principal), at: this.hostTime(),
      principal: { id: principal, kind: principal === this.principal ? 'service' : 'agent', displayName, epoch: 0 },
    }, this.principal)
  }

  private async ensureCapability(principal: PrincipalId, action: Capability['action'], resource: string): Promise<void> {
    const capability: Capability = {
      id: 'vaf:cap:' + principal + ':' + action + ':' + resource,
      issuer: this.principal, principal, action, resource,
      labels: { confidentiality: 0, integrity: 100 }, expiresAt: Number.MAX_SAFE_INTEGER, epoch: 0, caveats: [],
    }
    const existing = own(this.runtime.view().capabilities, capability.id)
    if (existing !== undefined) {
      if (!sameCapability(existing, capability)) throw new VafError('idempotency-conflict', 'VAF capability identity conflicts')
      return
    }
    await this.runtime.commit({ type: 'capability.issue', id: commandId('vaf:grant:' + capability.id), at: this.hostTime(), capability }, this.principal)
  }
}
