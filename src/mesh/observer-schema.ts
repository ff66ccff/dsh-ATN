import { z } from 'zod'

const id = z.string().regex(/\S/)
export const meshTarget = z.strictObject({ sessionId: id })
export const meshSnapshot = z.strictObject({
  view: z.strictObject({ sessionId: id, epoch: id, revision: z.number().int().nonnegative() }).optional(),
  contacts: z.array(z.strictObject({
    from: id, to: id, acceptedAt: z.int().nonnegative().max(8_640_000_000_000_000), // ECMAScript Date limit.
  })),
  reads: z.array(z.strictObject({ by: id, material: id, version: id })),
})

export type MeshSnapshot = z.infer<typeof meshSnapshot>
