import { createProjectHubAPI } from './bridge'
import type { Result } from '../../shared/contracts'

export function installRuntimeBridge(): void {
  // Tauri is the only active desktop runtime; never trust an inherited preload API.
  const host = window as typeof window & {
    __TAURI__?: { core: { invoke<T>(command: string, args: Record<string, unknown>): Promise<T> } }
  }
  window.projectHub = createProjectHubAPI(async (channel, input) => {
    if (!host.__TAURI__) throw new Error('Desktop runtime unavailable')
    return host.__TAURI__.core.invoke<Result<unknown>>('project_hub_invoke', { channel, input: input ?? null })
  })
}
