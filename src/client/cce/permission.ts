/** Shared authorization-failure recognition for CCE reads and presentation. */
const permissionCodes = new Set([
  'permission-denied',
  'not-live-principal',
  'capability-missing',
  'capability-expired',
  'capability-revoked',
  'label-denied',
  'epoch-stale',
])

export function isCcePermissionDenied(error: unknown): boolean {
  if (typeof error === 'string') return permissionCodes.has(error)
  if (typeof error !== 'object' || error === null) return false
  const candidate = error as { code?: unknown; status?: unknown; statusCode?: unknown }
  if (typeof candidate.code === 'string' && permissionCodes.has(candidate.code)) return true
  return candidate.status === 401 || candidate.status === 403 || candidate.statusCode === 401 || candidate.statusCode === 403
}
