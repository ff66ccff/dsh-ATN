import { strict as assert } from 'node:assert'
import { createHash } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import TypertRegistry from '@deepseek-ai/dsh-typert-registry'
import TypertGateway from '@deepseek-ai/dsh-api-gateway'
import RemoteAccess from '@deepseek-ai/dsh-api-remote-access'
import { CceError, artifactHash, commandId, contractId, missionId, principalId } from '../../../src/cce/protocol.ts'
import CcePlugin from '../../../src/cce/plugin.ts'
import { cceEvidenceDomain, StorageDomainEvidenceStore } from '../../../src/cce/evidence.ts'
import { bootKernel, createHostAgent } from '../../fixtures/kernel.ts'

function hashBytes(bytes: Uint8Array) {
  return artifactHash(createHash('sha256').update(bytes).digest('hex'))
}

function hasErrorCode(code: string) {
  return (error: unknown) => error instanceof CceError && error.code === code
}

test('durable Session-scoped Artifact bytes survive service restart and orphan bytes are reclaimed', async (t) => {
  const scratch = await mkdtemp(join(tmpdir(), 'dsh-atn-cce-evidence-persistence-'))
  const kernel = await bootKernel(scratch, { clock: () => 100 })
  t.after(async () => {
    await kernel.ctx.fiber.dispose()
    await rm(scratch, { recursive: true, force: true })
  })
  await kernel.ctx.plugin(TypertRegistry)
  await kernel.ctx.plugin(RemoteAccess)
  await kernel.ctx.plugin(TypertGateway)
  const root = await createHostAgent(kernel, 'cce-evidence-persistence-root')
  const firstFiber = await kernel.ctx.plugin(CcePlugin, { now: () => 100 })
  const service = kernel.ctx.cce

  const mission = await service.admit(root, {
    type: 'mission.create',
    id: commandId('command-evidence-persistence-mission'),
    at: 0,
    missionId: missionId('mission-evidence-persistence'),
    objective: 'Persist evidence bytes',
    successCriteria: 'Bytes survive a domain close and reopen',
    constraints: 'No provider calls',
    budget: 100,
    deadlineAt: 1_000,
    contracts: [{
      id: contractId('contract-evidence-persistence'),
      description: 'Publish durable bytes',
      budget: 100,
      deadlineAt: 1_000,
    }],
  })
  assert.equal(mission.accepted, true)

  const bytes = new Uint8Array([0, 255, 128, 1, 0, 42])
  const hash = hashBytes(bytes)
  await service.publishArtifact(root, {
    type: 'artifact.publish',
    id: commandId('command-evidence-persistence-publish'),
    at: 0,
    missionId: missionId('mission-evidence-persistence'),
    contractId: contractId('contract-evidence-persistence'),
    artifactHash: hash,
    labels: { confidentiality: 0, integrity: 0 },
  }, bytes)
  await firstFiber.dispose()

  const domain = await kernel.ctx.storageDomain.open(cceEvidenceDomain)
  const evidence = new StorageDomainEvidenceStore(domain, root.session.id)
  assert.deepEqual(await evidence.get(hash), bytes)
  const otherSessionEvidence = new StorageDomainEvidenceStore(domain, 'different-root-session')
  assert.equal(await otherSessionEvidence.get(hash), undefined)
  const orphanBytes = new Uint8Array([7, 0, 255])
  const orphanHash = hashBytes(orphanBytes)
  await evidence.put({
    hash: orphanHash,
    bytes: orphanBytes,
    labels: { confidentiality: 0, integrity: 0 },
    producer: principalId(root.id),
  }, {
    artifactHash: orphanHash,
    inputArtifactHashes: [],
    contractId: contractId('contract-evidence-persistence'),
    producer: principalId(root.id),
    at: 100,
  })
  await domain.close()

  const restartedFiber = await kernel.ctx.plugin(CcePlugin, { now: () => 100 })
  const restarted = kernel.ctx.cce
  await restarted.attach(root.session)
  const derivedBytes = new Uint8Array([1, 0, 2, 255])
  const derivedHash = hashBytes(derivedBytes)
  await restarted.publishArtifact(root, {
    type: 'artifact.publish',
    id: commandId('command-evidence-persistence-derived'),
    at: 0,
    missionId: missionId('mission-evidence-persistence'),
    contractId: contractId('contract-evidence-persistence'),
    artifactHash: derivedHash,
    labels: { confidentiality: 0, integrity: 0 },
    inputs: [hash],
  }, derivedBytes)
  await restartedFiber.dispose()

  const verifiedDomain = await kernel.ctx.storageDomain.open(cceEvidenceDomain)
  const verifiedEvidence = new StorageDomainEvidenceStore(verifiedDomain, root.session.id)
  assert.deepEqual(await verifiedEvidence.get(hash), bytes)
  assert.deepEqual(await verifiedEvidence.get(derivedHash), derivedBytes)
  assert.equal(await verifiedEvidence.get(orphanHash), undefined)
  await verifiedDomain.close()
})

test('Evidence recovery fails closed when referenced bytes are missing', async (t) => {
  const scratch = await mkdtemp(join(tmpdir(), 'dsh-atn-cce-evidence-missing-'))
  const kernel = await bootKernel(scratch, { clock: () => 100 })
  t.after(async () => {
    await kernel.ctx.fiber.dispose()
    await rm(scratch, { recursive: true, force: true })
  })
  await kernel.ctx.plugin(TypertRegistry)
  await kernel.ctx.plugin(RemoteAccess)
  await kernel.ctx.plugin(TypertGateway)
  const root = await createHostAgent(kernel, 'cce-evidence-missing-root')
  const fiber = await kernel.ctx.plugin(CcePlugin, { now: () => 100 })
  const service = kernel.ctx.cce
  await service.admit(root, {
    type: 'mission.create',
    id: commandId('command-missing-evidence-mission'),
    at: 0,
    missionId: missionId('mission-missing-evidence'),
    objective: 'Missing content',
    successCriteria: 'Recovery refuses incomplete evidence',
    constraints: 'No provider calls',
    budget: 10,
    deadlineAt: 1_000,
    contracts: [{
      id: contractId('contract-missing-evidence'),
      description: 'Publish a durable artifact',
      budget: 10,
      deadlineAt: 1_000,
    }],
  })
  const bytes = new Uint8Array([0, 1, 2])
  const hash = hashBytes(bytes)
  await service.publishArtifact(root, {
    type: 'artifact.publish',
    id: commandId('command-missing-evidence-publish'),
    at: 0,
    missionId: missionId('mission-missing-evidence'),
    contractId: contractId('contract-missing-evidence'),
    artifactHash: hash,
    labels: { confidentiality: 0, integrity: 0 },
  }, bytes)
  await fiber.dispose()

  const domain = await kernel.ctx.storageDomain.open(cceEvidenceDomain)
  const sessionKey = createHash('sha256').update(root.session.id, 'utf8').digest('hex')
  assert.equal(await domain.table('artifacts').delete(`${sessionKey}${hash}`), true)
  await domain.close()

  const restartedFiber = await kernel.ctx.plugin(CcePlugin, { now: () => 100 })
  try {
    const restarted = kernel.ctx.cce
    await assert.rejects(restarted.attach(root.session), hasErrorCode('journal-corrupt'))
  } finally {
    await restartedFiber.dispose()
  }
})
