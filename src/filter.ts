// Which of the registered tools an MCP client sees and may call.

/**
 * Harness's own tools: they run only in sessions harness made (they throw for any other) or need what only those have
 * (the chat being talked in, the agent's workspace and tasks). Never offered, whatever the settings say.
 */
export const HARNESS_TOOLS: ReadonlySet<string> = new Set([
  'bot_list', 'bot_send', 'chat_history', 'delegate_agent', 'deps_add', 'edit', 'exec', 'glob', 'grep', 'guild_kick',
  'guild_list', 'guild_members', 'guild_mute', 'harness_usage', 'list', 'logs_read', 'message_delete', 'model_switch',
  'owner_notes_list', 'owner_notes_manage', 'plugin_build', 'plugin_config_get', 'plugin_config_set', 'plugin_create',
  'plugin_deploy', 'plugin_details', 'plugin_list', 'plugin_rollback', 'plugin_test', 'read', 'reply', 'run_command',
  'task_cancel', 'task_list', 'todo', 'web_fetch', 'write',
])

/** Left out unless the settings say otherwise: changing the bot account's own profile, publishing to its Qzone */
export const DEFAULT_EXCLUDE = ['qq_self_*', 'qzone_publish']

/** `*` any run of characters, `?` one; the rest literally, case and all */
export function globToRegExp(glob: string): RegExp {
  const source = glob.trim().replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.')
  return new RegExp(`^${source}$`)
}

export interface FilterSettings {
  /** Names or globs; empty for every tool */
  include: readonly string[]
  /** Names or globs, over include */
  exclude: readonly string[]
}

export function toolFilter(settings: FilterSettings): (name: string) => boolean {
  const include = settings.include.filter(glob => glob.trim()).map(globToRegExp)
  const exclude = settings.exclude.filter(glob => glob.trim()).map(globToRegExp)
  return (name) => {
    if (HARNESS_TOOLS.has(name)) return false
    if (include.length && !include.some(pattern => pattern.test(name))) return false
    return !exclude.some(pattern => pattern.test(name))
  }
}
