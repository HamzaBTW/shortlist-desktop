import { needsAttention, type ToolCheck } from './health.ts'

export type SettingsTabId = 'folder' | 'engines' | 'permissions' | 'search' | 'app'

/**
 * Which Settings tabs show the ▲ badge. Folder & setup: a missing tool or a folder that isn't
 * usable. AI engines: the chosen engine is not ready (while it is still being checked, no badge).
 * `null` means not known yet, which never raises a badge.
 */
export function settingsTabAttention(input: {
  health: ToolCheck[] | null
  workspaceOk: boolean | null
  engineState: string | null
}): Record<SettingsTabId, boolean> {
  return {
    folder: needsAttention(input.health) || input.workspaceOk === false,
    engines: input.engineState !== null && input.engineState !== 'ready' && input.engineState !== 'checking',
    permissions: false,
    search: false,
    app: false
  }
}
