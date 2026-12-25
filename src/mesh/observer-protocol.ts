/** The host authorizes and projects these facts before either DTO crosses the wire. */
import { z } from 'zod'

const nonBlank = z.string().regex(/\S/)
const nonNegativeInt = z.int().nonnegative()
const rowFields = {
  at: z.union([z.literal(''), nonBlank]),
  actor: nonBlank,
  material: z.strictObject({ alias: nonBlank, version: nonBlank }).readonly().optional(),
}

const meshRowSchema = z.discriminatedUnion('kind', [
  z.strictObject({
    ...rowFields,
    kind: z.literal('received'),
    peer: nonBlank,
    persistence: z.enum(['confirmed', 'unknown']),
  }),
  z.strictObject({ ...rowFields, kind: z.literal('opened') }),
  z.strictObject({ ...rowFields, kind: z.literal('adopted'), source: z.literal('member') }),
  z.strictObject({ ...rowFields, kind: z.literal('unknown') }),
]).readonly()

export const meshPageSchema = z.strictObject({
  sessionId: nonBlank,
  epoch: nonBlank,
  revision: nonNegativeInt,
  sessionName: nonBlank,
  active: nonNegativeInt.nullable(),
  remainingRequests: nonNegativeInt.nullable(),
  stop: z.enum(['open', 'cancel-requested', 'cancelled', 'requested', 'settled', 'unknown']),
  solo: z.boolean().optional(),
  teamEnabled: z.boolean().optional(),
  rows: z.array(meshRowSchema).readonly(),
}).readonly()

export const meshSnapshotSchema = z.strictObject({
  contacts: z.array(z.strictObject({
    from: nonBlank,
    to: nonBlank,
    acceptedAt: nonNegativeInt.max(8_640_000_000_000_000), // Maximum ECMAScript Date in milliseconds.
  }).readonly()).readonly(),
  reads: z.array(z.strictObject({
    by: nonBlank,
    material: nonBlank,
    version: nonBlank,
  }).readonly()).readonly(),
}).readonly()

export type MeshPage = z.infer<typeof meshPageSchema>
export type MeshRow = z.infer<typeof meshRowSchema>
export type MeshSnapshot = z.infer<typeof meshSnapshotSchema>
