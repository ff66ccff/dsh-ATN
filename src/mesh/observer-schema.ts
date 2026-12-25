import { z } from 'zod'

const id = z.string().min(1)
export const meshTarget = z.strictObject({ sessionId: id })
export const meshSnapshot = z.strictObject({
  view: z.strictObject({ sessionId: id, epoch: id, revision: z.number().int().nonnegative() }).optional(),
  contacts: z.array(z.strictObject({ from: id, to: id, acceptedAt: z.number().int() })),
  reads: z.array(z.strictObject({ by: id, material: id, version: id })),
})

export type MeshSnapshot = z.infer<typeof meshSnapshot>
