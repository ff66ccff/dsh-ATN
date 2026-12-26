import { FLASH_ROUTE, runLive, type LiveOptions, type ModelClient } from './live-runner.ts'

export { FLASH_ROUTE }
export type FlashCompareClient = ModelClient<typeof FLASH_ROUTE>
export type FlashCompareOptions = LiveOptions<typeof FLASH_ROUTE>

export function runFlashCompare(options: FlashCompareOptions) {
  return runLive({ ...options, route: FLASH_ROUTE })
}
