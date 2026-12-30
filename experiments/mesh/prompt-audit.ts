/** Measure the fixed declaration and synthetic calls separately. No host or model runs. */
import { assertObjectJsonSchema, validateJsonSchemaValue } from '@deepseek-ai/dsh-tools'
import { meterContext } from '../../src/mesh/context-meter.ts'
import { intents } from './prompt-cases.ts'
import { layouts, surface, type Arm } from './prompt-lab.ts'

type Intent = typeof intents[number]

function encode(names: Set<string>, intent: Intent) {
  const { op, ...fields } = intent
  if (op === 'wait' && !names.has('mesh_wait')) return
  const board = op === 'task' || (op === 'look' && intent.view === 'tasks')
  if (board && !names.has('record') && !names.has('mesh_task')) return

  if (op === 'task') return { name: names.has('record') ? 'record' : 'mesh_task', args: { request: fields } }
  if (op === 'look') return { name: names.has('query') ? 'query' : 'mesh_look', args: { request: fields } }
  if (op === 'open' && names.has('query')) {
    return { name: 'query', args: { request: { view: 'fragment', ...fields } } }
  }
  if ((op === 'invite' || op === 'send') && names.has('contact')) {
    return { name: 'contact', args: { request: { action: op, ...fields } } }
  }
  return { name: 'mesh_' + op, args: fields }
}

export function audit(arm: Arm) {
  const { tools, prompt } = surface(arm)
  const names = new Set<string>(tools.map(t => t.name))
  for (const tool of tools) assertObjectJsonSchema(tool.parameters)
  const examples = intents.flatMap(intent => {
    const call = encode(names, intent)
    if (!call) return []
    const matches = tools.filter(t => validateJsonSchemaValue(t.parameters, call.args).length === 0)
    if (!matches.some(t => t.name === call.name)) throw new Error('unavailable')
    return [{ op: intent.op, ...call, matches: matches.length }]
  })
  const operations = tools.map(({ name }) => ({
    name, ops: [...new Set(examples.filter(e => e.name === name).map(e => e.op))],
  }))
  const { schemaBytes, promptBytes, contextBytes } = meterContext({
    run: arm, count: 2, events: [
      { seq: 1, actor: 'fixture', op: arm, kind: 'schema', text: JSON.stringify(tools) },
      { seq: 2, actor: 'fixture', op: arm, kind: 'prompt', text: prompt },
    ],
  }).total
  const metrics = {
    arm, schemaBytes, promptBytes, fixedBytes: contextBytes,
    roughTokens: Math.ceil(contextBytes / 3),
    guidanceSentences: prompt.split('。').filter(Boolean).length,
    operations, multiOpNames: operations.filter(t => t.ops.length > 1).length,
    examples: examples.length, ambiguousArgs: examples.filter(e => e.matches > 1).length,
    // One compact call per enabled fixture. This is not a sequence or part of the prompt.
    sampleCallBytes: examples.reduce((sum, { name, args }) => sum + Buffer.byteLength(JSON.stringify({ name, args })), 0),
  }
  return { metrics, prompt, tools, examples }
}

if (import.meta.main) {
  const [arm, ...extra] = process.argv.slice(2)
  if (extra.length || (arm !== undefined && !Object.hasOwn(layouts, arm))) {
    console.error('Usage: node experiments/mesh/prompt-audit.ts [C3|C4|C5|M5|M3|M4|M4W]')
    process.exitCode = 1
  } else {
    const report = arm ? audit(arm as Arm) : (Object.keys(layouts) as Arm[]).map(a => audit(a).metrics)
    console.log(JSON.stringify(report, null, 2))
  }
}
