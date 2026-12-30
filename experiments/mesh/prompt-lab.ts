/** Offline DSH declarations. No registry writes, model adapters or host execution. */
import type { JsonSchemaNode } from '@deepseek-ai/dsh-tools'

const prompt = '可以独自完成，也可以随时找同伴。把有用的发现直接发给需要它的人，必要时打开原始材料核对。'
const look = '查看可见成员与容量、材料索引或凭 key 查回执。索引不含原文，受理不代表已读。'
const board = '可查共享事项，key 指定一项。'
const open = '按 id 和版本读获准原文。offset 和 bytes 以 UTF-8 字节计，最多 8192 字节。'
const invite = '向新同伴提问。'
const send = '把消息发给已有同伴 to，不创建成员。'
const share = 'refs 最多附 4 个本人已读且可向对方分享的 UTF-8 字节区间 [start,end)，接收者需自行读取。'
const task = '可选共享事项。更新需当前 revision，仅根可改派。'
const wait = '可选，限时等本人收件箱新输入，可取消，不自动续等。'

const str = { type: 'string' } as const
const int = { type: 'integer' } as const
const tag = (value: string) => ({ ...str, const: value })
function object(properties: Record<string, JsonSchemaNode>, required = Object.keys(properties)) {
  return { type: 'object' as const, properties, required, additionalProperties: false }
}

// DSH requires an object root and rejects type alongside oneOf.
const choice = (...oneOf: JsonSchemaNode[]) => object({ request: { oneOf } })
const address = { id: str, version: str }
const read = { ref: object(address), offset: int, bytes: int }
const refs = { type: 'array', items: object({ ...address, start: int, end: int }) } as const
const question = { question: str, refs }
const message = { to: str, text: str, refs }
const version = { id: str, revision: int }
const mutation = choice(
  object({ action: tag('create'), subject: str, description: str }),
  object({ action: { ...str, enum: ['claim', 'release', 'complete', 'reopen'] }, ...version }),
  object({ action: tag('reassign'), ...version, to: str }),
)

export const layouts = {
  C3: ['query', 'contact', 'record'],
  C4: ['query', 'mesh_invite', 'mesh_send', 'record'],
  C5: ['mesh_look', 'mesh_invite', 'mesh_send', 'mesh_open', 'record'],
  M5: ['mesh_look', 'mesh_invite', 'mesh_send', 'mesh_open', 'mesh_task'],
  M3: ['query', 'mesh_invite', 'mesh_send'],
  M4: ['mesh_look', 'mesh_invite', 'mesh_send', 'mesh_open'],
  M4W: ['mesh_look', 'mesh_invite', 'mesh_send', 'mesh_open', 'mesh_wait'],
} as const
export type Arm = keyof typeof layouts

export function surface(arm: Arm) {
  const team = layouts[arm].some(name => name === 'record' || name === 'mesh_task')
  const directory = look + (team ? board : '')
  const views = [
    object({ view: { ...str, enum: team ? ['peers', 'materials', 'tasks'] : ['peers', 'materials'] }, cursor: str }, ['view']),
    object({ view: tag('receipt'), key: str }),
  ]
  if (team) views.push(object({ view: tag('tasks'), key: str }))
  const catalog = {
    query: {
      description: directory + open,
      parameters: choice(...views, object({ view: tag('fragment'), ...read }, ['view', 'ref'])),
    },
    contact: {
      description: invite + send + share,
      parameters: choice(
        object({ action: tag('invite'), ...question }, ['action', 'question']),
        object({ action: tag('send'), ...message }, ['action', 'to', 'text']),
      ),
    },
    record: { description: task, parameters: mutation },
    mesh_look: { description: directory, parameters: choice(...views) },
    mesh_invite: { description: invite + share, parameters: object(question, ['question']) },
    mesh_send: { description: send + share, parameters: object(message, ['to', 'text']) },
    mesh_open: { description: open, parameters: object(read, ['ref']) },
    mesh_task: { description: task, parameters: mutation },
    mesh_wait: { description: wait, parameters: object({ timeoutMs: int }) },
  }
  const tools = layouts[arm].map(name => ({ name, ...catalog[name] }))
  return { prompt, tools }
}
