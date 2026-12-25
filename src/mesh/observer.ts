import { meshSnapshotSchema, type MeshSnapshot } from './observer-protocol.ts'

interface MeshScope {
  readonly workspaceId: string
  readonly cwd: string
  readonly rootId: string
  readonly runId: string
}

interface ObserverGrant extends MeshScope {
  readonly loginEpoch: number
  readonly grantEpoch: number
  readonly sessions: ReadonlySet<string>
  readonly materials: ReadonlyMap<string, ReadonlySet<string>>
}

interface History extends MeshScope, MeshSnapshot {
  readonly sessionId: string
}

/** Host only. The Remote must verify the caller and local connection on each authorize call. */
export async function readMeshSnapshot(
  sessionId: string,
  authorize: () => ObserverGrant | undefined,
  load: (sessionId: string) => Promise<History | undefined>,
): Promise<MeshSnapshot | null> {
  const initial = authorize()
  if (!initial?.sessions.has(sessionId) || !initial.sessions.has(initial.rootId)) return null
  // Capture scalar identities before awaiting storage. A live grant can change in place.
  const { loginEpoch, grantEpoch, workspaceId, cwd, rootId, runId } = initial
  const matches = (scope: MeshScope) => scope.workspaceId === workspaceId && scope.cwd === cwd
    && scope.rootId === rootId && scope.runId === runId
  const record = await load(sessionId)
  const current = authorize()
  if (!current || current.loginEpoch !== loginEpoch || current.grantEpoch !== grantEpoch
    || !matches(current) || !current.sessions.has(rootId) || !current.sessions.has(sessionId)
    || !record || record.sessionId !== sessionId || !matches(record)) return null

  // Only the host may filter. Project individual fields, then validate the whole
  // response so even a malformed allowed field cannot carry a nested payload.
  const result = meshSnapshotSchema.safeParse({
    contacts: record.contacts
      .filter(contact => current.sessions.has(contact.from) && current.sessions.has(contact.to))
      .map(({ from, to, acceptedAt }) => ({ from, to, acceptedAt })),
    reads: record.reads
      .filter(read => current.sessions.has(read.by) && current.materials.get(read.material)?.has(read.version))
      .map(({ by, material, version }) => ({ by, material, version })),
  })
  return result.success ? result.data : null
}
