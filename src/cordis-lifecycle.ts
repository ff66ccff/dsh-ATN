import type { Context } from '@deepseek-ai/cordis'

type Fiber = Context['fiber']

// Cordis 4.3.0 predates the public lifecycle getters. Its uid is cleared at
// disposal, including while the state still reads LOADING (1) or ACTIVE (2).
export function fiberIsLive(fiber: Pick<Fiber, 'uid' | 'state'> & { isLive?: boolean }): boolean {
  return fiber.isLive ?? (fiber.uid !== null && (fiber.state === 1 || fiber.state === 2))
}

export function fiberIsDisposed(fiber: Pick<Fiber, 'uid'> & { isDisposed?: boolean }): boolean {
  return fiber.isDisposed ?? fiber.uid === null
}
