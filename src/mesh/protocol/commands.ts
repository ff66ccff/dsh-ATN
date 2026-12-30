import { z } from 'zod/v4'

const text = z.string().min(1).refine(value => !/\p{Surrogate}/u.test(value))
const id = text.regex(/\S/)
const index = z.int().nonnegative()
const message = text.max(4096).refine(value => Buffer.byteLength(value, 'utf8') <= 4096)

export const pointerSchema = z.strictObject({ id, version: id })
export const fragmentSchema = pointerSchema
  .extend({ start: index, end: index.positive() })
  .refine(({ start, end }) => start < end)

const refs = z.array(fragmentSchema).max(4).optional()
const task = { id, revision: index }

function command<const Name extends string>(name: Name) {
  return <Shape extends z.ZodRawShape>(shape: Shape) =>
    z.strictObject({ command: z.literal(name), ...shape })
}

const query = command('query')
const contact = command('contact')
const record = command('record')

export const commandSchema = z.discriminatedUnion('command', [
  z.discriminatedUnion('view', [
    query({ view: z.enum(['peers', 'materials', 'tasks']), cursor: id.optional() }),
    query({ view: z.literal('receipt'), key: id }),
    query({
      view: z.literal('fragment'), ref: pointerSchema,
      offset: index.optional(), bytes: z.int().positive().max(8192).optional(),
    }),
  ]),
  z.discriminatedUnion('action', [
    contact({ action: z.literal('invite'), question: message, refs }),
    contact({ action: z.literal('send'), to: id, text: message, refs }),
  ]),
  z.discriminatedUnion('action', [
    record({ action: z.literal('create'), subject: text, description: text }),
    record({ action: z.enum(['claim', 'release', 'complete', 'reopen']), ...task }),
    record({ action: z.literal('reassign'), ...task, to: id }),
  ]),
])

export type Command = z.infer<typeof commandSchema>

const descriptions = {
  query: 'List peers, materials or tasks, check a receipt, or read up to 8192 bytes of a material version.',
  contact: 'Invite a peer or send a message (4096 UTF-8 bytes max). Cite opened byte ranges [start,end).',
  record: 'Create a task or update it using its current revision.',
}

// The tool name supplies command. Byte length and start < end are checked at runtime.
export const modelTools = commandSchema.options.map(({ options }) => {
  const name = options[0].shape.command.value
  const oneOf = options.map(branch => {
    const { command, ...fields } = branch.shape
    const { $schema, ...schema } = z.toJSONSchema(z.strictObject(fields), { target: 'draft-7' })
    return schema
  })
  return { name, description: descriptions[name], parameters: { type: 'object', oneOf } }
})
