/** Narrow, type-only projection of dsh-better-sidebar/client/service 0.37.0.
 * Consumer-owned to keep an optional provider out of the development dependency graph.
 * Source: src/client/service.ts at ede7f7dc2fe9ea822af932f53b7f925e0de3c03d.
 * Only consumed fields are projected. In particular we never request composer callbacks.
 */
import type { Context } from '@deepseek-ai/cordis'
import type { ReactNode } from 'react'

interface SessionScope { sessionId: string; cwd?: string; repoRoot?: string }
export interface TabComponentProps {
  ctx: Context
  store: unknown
  scope: SessionScope
  tab: { id: string; type: string; title: string; path?: string; line?: number; meta?: unknown }
  visible: boolean
}
export interface TabDescriptor {
  id: string
  title: string | (() => string)
  description?: string | (() => string)
  order?: number
  single?: boolean
  available?: (ctx: Context, scope: SessionScope, state: unknown) => boolean
  component: (props: TabComponentProps) => ReactNode
}
export interface BetterSidebarRegistration {
  registerTab: (descriptor: TabDescriptor) => () => void
}
declare module '@deepseek-ai/cordis' {
  interface Context {
    betterSidebar: BetterSidebarRegistration
  }
}
