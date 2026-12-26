/** Narrow, type-only projection of dsh-better-sidebar/client/service 0.36.0.
 * Consumer-owned to keep an optional provider out of the development dependency graph.
 * Source: src/client/service.ts at 3116c5f34f2a6d439efc7deca474c8474c7b0f9a.
 * Only consumed fields are projected. In particular we never request composer callbacks.
 */
import type { Context } from '@deepseek-ai/cordis'
import type { ReactNode } from 'react'

export interface TabComponentProps {
    ctx: Context
    store: unknown
    scope: { sessionId: string; cwd?: string }
    tab: { id: string; type: string; title: string; path?: string; line?: number; meta?: unknown }
    visible: boolean
  }
export interface TabDescriptor {
    id: string
    title: string | (() => string)
    description?: string | (() => string)
    order?: number
    single?: boolean
    available?: (ctx: Context, scope: { sessionId: string; cwd?: string }, state: unknown) => boolean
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
