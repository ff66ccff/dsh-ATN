/** Independent single-intent fixtures. These are never part of the prompt. */
const ref = { id: 'sample', version: 'v1' }
const refs = [{ ...ref, start: 0, end: 3 }]
const version = { id: 't1', revision: 1 }

export const intents = [
  { op: 'look', view: 'peers' },
  { op: 'look', view: 'materials', cursor: 'page2' },
  { op: 'look', view: 'receipt', key: 'op1' },
  { op: 'open', ref },
  { op: 'open', ref, offset: 0, bytes: 3 },
  { op: 'invite', question: '有反例吗？' },
  { op: 'invite', question: '如何解释这段？', refs },
  { op: 'send', to: 'peer1', text: '还有其他解释吗？' },
  { op: 'send', to: 'peer1', text: '有一处例外。', refs },
  { op: 'look', view: 'tasks' },
  { op: 'look', view: 'tasks', key: 't1' },
  { op: 'task', action: 'create', subject: '例外', description: '核对适用条件' },
  { op: 'task', action: 'claim', ...version },
  { op: 'task', action: 'release', ...version },
  { op: 'task', action: 'complete', ...version },
  { op: 'task', action: 'reopen', ...version },
  { op: 'task', action: 'reassign', ...version, to: 'peer1' },
  { op: 'wait', timeoutMs: 500 },
] as const
