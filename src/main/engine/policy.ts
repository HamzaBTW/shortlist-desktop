import { readFileSync } from 'node:fs'
import path from 'node:path'
import { parseMcpToolName } from '../../shared/mcp.ts'
import { resolveSafe } from './fs-safe.ts'

// Rules the app applies on top of the workspace's own .claude/settings.json.
// The CLI only asks us about actions those settings don't already allow.
// Some actions are refused outright; everything else goes to the person.

export type Verdict = { decision: 'deny'; reason: string } | { decision: 'ask'; protectedPath?: boolean } | { decision: 'allow' }

export interface PolicyOptions {
  /** Let WebFetch / WebSearch go ahead without a card. */
  allowWeb?: boolean
  /** Auto-approve: everything that would ask goes ahead. The hard refusals below still apply. */
  autoApprove?: boolean
  /** The slash command this run belongs to (apply, scrape, ...), as the app started it. */
  command?: string
}

const WEB_TOOLS = new Set(['WebFetch', 'WebSearch'])

export type DenyReason = 'outsideFolder' | 'gitPush' | 'deleteFolder' | 'admin' | 'indeedResume' | 'indeedCompany'

const SHELL_TOOLS = new Set(['Bash', 'PowerShell'])
const FILE_TOOLS: Record<string, string> = {
  Write: 'file_path',
  Edit: 'file_path',
  MultiEdit: 'file_path',
  NotebookEdit: 'notebook_path'
}

const SHELL_RULES: { reason: DenyReason; pattern: RegExp }[] = [
  { reason: 'gitPush', pattern: /\bgit\b[^\n;&|]*\bpush\b/i },
  // rm -r / -rf / -fr / --recursive, rmdir /s, rd /s, del /s, Remove-Item -Recurse
  { reason: 'deleteFolder', pattern: /\brm\s+(-[a-z]*r[a-z]*|--recursive)\b/i },
  { reason: 'deleteFolder', pattern: /\b(rmdir|rd|del|erase)\b[^\n;&|]*\s\/s\b/i },
  { reason: 'deleteFolder', pattern: /\bremove-item\b[^\n;&|]*-r(ecurse)?\b/i },
  { reason: 'deleteFolder', pattern: /\b(ri|rm|rmdir|del)\b[^\n;&|]*-recurse\b/i },
  { reason: 'admin', pattern: /\b(sudo|doas|runas|su)\b/i },
  { reason: 'admin', pattern: /-verb\s+runas\b/i }
]

function isInside(folder: string, target: string): boolean {
  const base = path.resolve(folder)
  const full = path.resolve(base, target)
  const a = process.platform === 'win32' ? base.toLowerCase() : base
  const b = process.platform === 'win32' ? full.toLowerCase() : full
  const rel = path.relative(a, b)
  return rel === '' || !(rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel))
}

/**
 * The Indeed connector's tools, whatever the connector is called on this machine
 * (e.g. mcp__claude_ai_Indeed__search_jobs). Returns the tool's own name, or null.
 */
export function indeedTool(tool: string): string | null {
  // mcp__<server>__<tool>: exactly three parts, and the server's name says Indeed.
  const [prefix, server, name, ...rest] = tool.split('__')
  if (prefix !== 'mcp' || !server || !name || rest.length > 0) return null
  return /^[A-Za-z0-9_-]*indeed[A-Za-z0-9_-]*$/i.test(server) && /^[A-Za-z0-9_]+$/.test(name) ? name : null
}

function judgeIndeed(name: string, command: string | undefined): Verdict {
  switch (name) {
    // Searching and reading a posting is what the connector is for: no card.
    case 'search_jobs':
    case 'get_job_details':
      return { decision: 'allow' }
    // The person's own Indeed résumé: never read by any command.
    case 'get_resume':
      return { decision: 'deny', reason: 'indeedResume' }
    // Company details only help when drafting an application.
    case 'get_company_data':
      return command === 'apply' ? { decision: 'ask' } : { decision: 'deny', reason: 'indeedCompany' }
    default:
      return { decision: 'ask' }
  }
}

export function judge(tool: string, input: Record<string, unknown>, workspace: string, opts: PolicyOptions = {}): Verdict {
  const verdict = judgeOne(tool, input, workspace, opts)
  // Auto-approve only turns a question into a yes. A refusal stays a refusal, and so does the
  // question about the framework's own code (.claude/, tools/).
  return opts.autoApprove && verdict.decision === 'ask' && !verdict.protectedPath ? { decision: 'allow' } : verdict
}

function judgeOne(tool: string, input: Record<string, unknown>, workspace: string, opts: PolicyOptions): Verdict {
  const indeed = indeedTool(tool)
  if (indeed) return judgeIndeed(indeed, opts.command)

  if (WEB_TOOLS.has(tool)) return opts.allowWeb ? { decision: 'allow' } : { decision: 'ask' }

  const fileKey = FILE_TOOLS[tool]
  if (fileKey) {
    const target = input[fileKey]
    if (typeof target !== 'string' || !isInside(workspace, target)) {
      return { decision: 'deny', reason: 'outsideFolder' }
    }
    return { decision: 'ask' }
  }

  if (SHELL_TOOLS.has(tool)) {
    const command = typeof input['command'] === 'string' ? input['command'] : ''
    for (const rule of SHELL_RULES) {
      if (rule.pattern.test(command)) return { decision: 'deny', reason: rule.reason }
    }
  }
  return { decision: 'ask' }
}

// ---- The built-in engine ("API key"): its own tools are judged here, nothing is handed to a CLI. ----

export interface BuiltinOptions extends PolicyOptions {
  /** File changes inside the folder go ahead (the "accept edits" default). */
  acceptEdits: boolean
  /** Shell commands the folder's own .claude/settings.json allows (see readShellAllowList). */
  shellAllow?: string[]
  /** The optional MCP servers connected for this run, by name (web-search ones follow the web setting). */
  mcp?: Record<string, { webSearch: boolean }>
}

const READ_TOOLS = new Set(['Read', 'Glob', 'Grep'])
const CHAINING = /[;|&`$<>()\n\r]/


/** `Bash(python tools/x.py:*)` style entries of the folder's permissions.allow, as plain prefixes. */
export function readShellAllowList(workspace: string): string[] {
  try {
    const raw = JSON.parse(readFileSync(path.join(workspace, '.claude', 'settings.json'), 'utf8')) as { permissions?: { allow?: unknown } }
    const allow = Array.isArray(raw.permissions?.allow) ? raw.permissions!.allow : []
    return allow.filter((a): a is string => typeof a === 'string').flatMap((a) => {
      const m = /^(?:Bash|PowerShell)\((.+)\)$/.exec(a)
      return m ? [m[1]!.replace(/(?::\*|\s\*)$/, '')] : []
    })
  } catch {
    return []
  }
}

/** Allowed only when the command starts with an allowed entry and chains nothing after it. */
export function shellAllowed(command: string, allow: string[]): boolean {
  if (!command || CHAINING.test(command)) return false
  return allow.some((entry) => entry.length > 0 && (command === entry || command.startsWith(`${entry} `)))
}

export function judgeBuiltin(tool: string, input: Record<string, unknown>, workspace: string, opts: BuiltinOptions): Verdict {
  const verdict = judgeBuiltinOne(tool, input, workspace, opts)
  return opts.autoApprove && verdict.decision === 'ask' && !verdict.protectedPath ? { decision: 'allow' } : verdict
}

function judgeBuiltinOne(tool: string, input: Record<string, unknown>, workspace: string, opts: BuiltinOptions): Verdict {
  if (READ_TOOLS.has(tool)) {
    const target = tool === 'Read' ? input['file_path'] : tool === 'Grep' ? (input['path'] === undefined ? '.' : input['path']) : '.'
    return resolveSafe(workspace, target).ok ? { decision: 'allow' } : { decision: 'deny', reason: 'outsideFolder' }
  }
  if (tool === 'Write' || tool === 'Edit') {
    const r = resolveSafe(workspace, input['file_path'])
    if (!r.ok) return { decision: 'deny', reason: 'outsideFolder' }
    // The framework's own code and commands always ask, even with "accept edits" on.
    if (r.protectedPath) return { decision: 'ask', protectedPath: true }
    return opts.acceptEdits ? { decision: 'allow' } : { decision: 'ask' }
  }
  if (tool === 'WebFetch') return opts.allowWeb ? { decision: 'allow' } : { decision: 'ask' }
  if (SHELL_TOOLS.has(tool)) {
    const command = typeof input['command'] === 'string' ? input['command'] : ''
    for (const rule of SHELL_RULES) if (rule.pattern.test(command)) return { decision: 'deny', reason: rule.reason }
    return shellAllowed(command, opts.shellAllow ?? []) ? { decision: 'allow' } : { decision: 'ask' }
  }
  // A tool of an MCP server the person added: the Indeed rules come first (the résumé is never
  // read, whatever the server is called), then a search server follows the web-lookup setting,
  // and every other tool asks, showing its name and arguments.
  const indeed = indeedTool(tool)
  if (indeed) return judgeIndeed(indeed, opts.command)
  const m = parseMcpToolName(tool)
  const server = m ? opts.mcp?.[m.server] : undefined
  if (server) return server.webSearch && opts.allowWeb ? { decision: 'allow' } : { decision: 'ask' }
  // Anything unknown is never run.
  return { decision: 'deny', reason: 'unknownTool' }
}
