// Red-phase public surface. No request is admitted until the wire checks exist.
function unavailable(..._args: unknown[]): never {
  throw new Error('protocol-unavailable')
}

export const modelTools: readonly { name: string, description: string, parameters: object }[] = []
export const parseCommand = unavailable
export const negotiateVersion = unavailable
export const canonicalJson = unavailable
export const verifyRequest: (...args: unknown[]) => {
  request: { command: unknown }
  key: string
  fingerprint: string
  replay: boolean
} = unavailable
export const readFragment: (...args: unknown[]) => { text: string } = unavailable
export const advanceEvidence = unavailable
