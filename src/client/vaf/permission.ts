/** Shared authorization-failure recognition for VAF reads and controls. */
export const vafPermissionDeniedCodes = [
  'permission-denied',
  'remote-access/denied',
  'not-live-principal',
  'capability-missing',
  'capability-expired',
  'capability-revoked',
  'label-denied',
  'epoch-stale',
  'evidence-not-owned',
] as const

const permissionCodes = new Set<string>(vafPermissionDeniedCodes)

function errorCode(error: unknown): string | undefined {
  if (typeof error === 'string') return error
  if (typeof error !== 'object' || error === null) return undefined
  const code = (error as { code?: unknown }).code
  return typeof code === 'string' ? code : undefined
}

/** Classify by stable code or HTTP status, never by localized message text. */
export function isVafPermissionDenied(error: unknown): boolean {
  if (typeof error === 'string') return permissionCodes.has(error)
  if (typeof error !== 'object' || error === null) return false
  const candidate = error as { code?: unknown; status?: unknown; statusCode?: unknown }
  if (typeof candidate.code === 'string' && permissionCodes.has(candidate.code)) return true
  return candidate.status === 401 || candidate.status === 403 || candidate.statusCode === 401 || candidate.statusCode === 403
}

/** VAF Remote masks nonexistent and unauthorized resources with the same non-disclosing code. */
export function isVafEndpointPermissionDenied(error: unknown, endpoint: string): boolean {
  if (isVafPermissionDenied(error)) return true
  return endpoint.startsWith('vaf/') && errorCode(error) === 'unknown-resource'
}

/** Stable, non-message denial code for display; never reflects server-provided prose. */
export function vafPermissionDenialCode(error: unknown, endpoint: string): string | undefined {
  if (!isVafEndpointPermissionDenied(error, endpoint)) return undefined
  return errorCode(error) ?? 'permission-denied'
}
