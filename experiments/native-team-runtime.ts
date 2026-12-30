/** Experiment-side directory and birth admission over official continuable providers. */
import type { Context } from '@deepseek-ai/cordis'
import type { ContentBlock } from '@deepseek-ai/dsh-llm'
import type { SessionHeader } from '@deepseek-ai/dsh-session'
import type { SessionDataCreateOptions } from '@deepseek-ai/dsh-session-data'
import PersistedSessionDataService from '@deepseek-ai/dsh-session-data-persisted'
import * as SubagentTools from '@deepseek-ai/dsh-tool-subagent'
import LocalFileSystem from '@deepseek-ai/dsh-fs-local'
import WorkingDirectory from '@deepseek-ai/dsh-working-directory'

export const NATIVE_TEAM_PROTOCOL = 'task-board-continuable-subagents-v1' as const
export const NATIVE_TEAM_BASELINE = 'harness-0.4.0-alpha.2-native-team-v1' as const

/** Marker appended by Harness to a parent-delivered child's initial task. */
export const INITIAL_DELEGATION_GUIDANCE = 'Your final answer is delivered automatically if your parent is still online.'

/** Initial delegation is activation input, not a peer relay or evidence transport. */
export function isInitialDelegation(content: readonly ContentBlock[]): boolean {
  return content.some(block => block.type === 'text' && block.text.includes(INITIAL_DELEGATION_GUIDANCE))
}

export async function installTeamDirectory(ctx: Context, cwd: string): Promise<void> {
  await ctx.plugin(LocalFileSystem, { cwd })
  await ctx.plugin(WorkingDirectory, { defaultDirectory: cwd })
}

export async function installNativeTeamTools(ctx: Context): Promise<void> {
  for (const [provider, toolName] of [['spawn', 'subagent'], ['fork', 'subagent_fork']]) {
    if (!ctx.subagents.getProvider(provider)?.continuable) throw new Error(`Missing official continuable ${provider} provider`)
    await ctx.plugin(SubagentTools, { provider, toolName, maxDepth: 1 })
  }
}

/** Mount only in the native-team kernel. Spawn and fork both create data, while cold resumes open it. */
export function createNativeTeamBirthLimit(maxAgents: number, rejected: () => void = () => {}) {
  if (!Number.isSafeInteger(maxAgents) || maxAgents < 2) throw new TypeError('native-team requires at least two agent slots')
  const identities = new Set<string>()
  let rejectedCreations = 0
  const sessionData: typeof PersistedSessionDataService = class extends PersistedSessionDataService {
    protected override async createData(header: SessionHeader, options: SessionDataCreateOptions) {
      if (header.origin === 'subagent') {
        // Reserve synchronously before storage. A subsequent startup failure still consumes this identity.
        if (identities.size >= maxAgents - 1 && !identities.has(header.id)) {
          rejectedCreations++; rejected()
          throw new Error('pilot-native-team-total-agent-cap')
        }
        identities.add(header.id)
      }
      return super.createData(header, options)
    }
  }
  return { sessionData, snapshot: () => ({ limitIncludingEntry: maxAgents, admittedChildIdentities: identities.size,
    rejectedCreations, unit: 'distinct child creation identities; cold resumes reuse identity and step allocation',
    startupFailurePolicy: 'failures from session data creation onward retain a consumed reservation' }) }
}
