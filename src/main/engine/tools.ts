import { spawn } from 'node:child_process'
import { mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { resolveSafe } from './fs-safe.ts'
import type { ToolSpec } from './providers/types.ts'
import { fetchPage } from './web-fetch.ts'

// The built-in tools of the "API key" engine. They run here, in the main process, only after the
// policy (policy.ts) has judged the exact request. Output is always capped.

export const MAX_OUTPUT = 32 * 1024
const MAX_FILE_BYTES = 2 * 1024 * 1024
const SKIP_DIRS = new Set(['.git', 'node_modules', '.venv', '__pycache__'])
const BASH_TIMEOUT_MS = 120_000

export function cap(text: string, max = MAX_OUTPUT): string {
  if (text.length <= max) return text
  return `${text.slice(0, max)}\n... [cut: ${text.length - max} more characters]`
}

const str = (v: unknown): string => (typeof v === 'string' ? v : '')

export const shellName = (): 'PowerShell' | 'Bash' => (process.platform === 'win32' ? 'PowerShell' : 'Bash')

export function toolSpecs(): ToolSpec[] {
  const shell = shellName()
  return [
    { name: 'Read', description: 'Read a text file inside the folder. Returns numbered lines.', schema: { type: 'object', properties: { file_path: { type: 'string', description: 'Path relative to the folder' }, offset: { type: 'integer', description: 'First line, from 1' }, limit: { type: 'integer', description: 'Number of lines' } }, required: ['file_path'] } },
    { name: 'Write', description: 'Create or overwrite a text file inside the folder.', schema: { type: 'object', properties: { file_path: { type: 'string' }, content: { type: 'string' } }, required: ['file_path', 'content'] } },
    { name: 'Edit', description: 'Replace one exact piece of text in a file. old_string must occur exactly once.', schema: { type: 'object', properties: { file_path: { type: 'string' }, old_string: { type: 'string' }, new_string: { type: 'string' } }, required: ['file_path', 'old_string', 'new_string'] } },
    { name: 'Glob', description: 'List files in the folder matching a pattern such as "cv/*.tex" or "**/*.md".', schema: { type: 'object', properties: { pattern: { type: 'string' } }, required: ['pattern'] } },
    { name: 'Grep', description: 'Search file contents in the folder with a regular expression.', schema: { type: 'object', properties: { pattern: { type: 'string' }, path: { type: 'string', description: 'Folder or file to search, default the whole folder' } }, required: ['pattern'] } },
    { name: shell, description: `Run a ${shell === 'PowerShell' ? 'PowerShell' : 'shell'} command in the folder. API keys are not available to it.`, schema: { type: 'object', properties: { command: { type: 'string' } }, required: ['command'] } },
    { name: 'WebFetch', description: 'Read a public web page and return its text.', schema: { type: 'object', properties: { url: { type: 'string' } }, required: ['url'] } },
    { name: 'AskUserQuestion', description: 'Ask the person one or more multiple-choice questions and wait for the answers.', schema: { type: 'object', properties: { questions: { type: 'array', items: { type: 'object', properties: { question: { type: 'string' }, header: { type: 'string' }, multiSelect: { type: 'boolean' }, options: { type: 'array', items: { type: 'object', properties: { label: { type: 'string' }, description: { type: 'string' } }, required: ['label'] } } }, required: ['question', 'options'] } } }, required: ['questions'] } }
  ]
}

/** The environment a command gets: the person's own, minus anything that looks like a credential. */
export function scrubbedEnv(base: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {}
  for (const [k, v] of Object.entries(base)) {
    if (/KEY|TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIAL|AUTH|COOKIE|SESSION/i.test(k)) continue
    if (/^(ANTHROPIC|OPENAI|GEMINI|GOOGLE_API|OPENROUTER|CLAUDE_CODE)_/i.test(k)) continue
    env[k] = v
  }
  for (const k of ['ELECTRON_RUN_AS_NODE', 'ELECTRON_RENDERER_URL']) delete env[k]
  return env
}

export interface ToolContext {
  workspace: string
  signal: AbortSignal
}

function walk(root: string, visit: (file: string) => boolean): void {
  const stack = [root]
  while (stack.length > 0) {
    const dir = stack.pop()!
    let entries
    try {
      entries = readdirSync(dir, { withFileTypes: true })
    } catch {
      continue
    }
    for (const e of entries) {
      const full = path.join(dir, e.name)
      if (e.isDirectory()) {
        if (!SKIP_DIRS.has(e.name)) stack.push(full)
      } else if (e.isFile() && visit(full)) return
    }
  }
}

/** A small glob: * (not across folders), ** (across folders), ? (one character). */
export function globToRegExp(pattern: string): RegExp {
  let re = ''
  const p = pattern.replace(/\\/g, '/')
  for (let i = 0; i < p.length; i++) {
    const c = p[i]!
    if (c === '*') {
      if (p[i + 1] === '*') {
        re += p[i + 2] === '/' ? '(?:.*/)?' : '.*'
        i += p[i + 2] === '/' ? 2 : 1
      } else re += '[^/]*'
    } else if (c === '?') re += '[^/]'
    else re += c.replace(/[.+^${}()|[\]\\]/g, '\\$&')
  }
  return new RegExp(`^${re}$`, process.platform === 'win32' ? 'i' : '')
}

function runShell(command: string, ctx: ToolContext): Promise<string> {
  const win = process.platform === 'win32'
  const file = win ? 'powershell.exe' : '/bin/sh'
  const args = win ? ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', command] : ['-c', command]
  return new Promise((resolve) => {
    const child = spawn(file, args, { cwd: ctx.workspace, env: scrubbedEnv(), windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
    let out = ''
    const take = (d: Buffer): void => {
      if (out.length < MAX_OUTPUT * 2) out += d.toString()
    }
    child.stdout.on('data', take)
    child.stderr.on('data', take)
    const kill = (): void => {
      if (child.exitCode === null) child.kill()
    }
    const timer = setTimeout(kill, BASH_TIMEOUT_MS)
    ctx.signal.addEventListener('abort', kill, { once: true })
    child.on('error', () => {
      clearTimeout(timer)
      ctx.signal.removeEventListener('abort', kill)
      resolve('The command could not be started.')
    })
    child.on('close', (code) => {
      clearTimeout(timer)
      ctx.signal.removeEventListener('abort', kill)
      resolve(cap(`${out}${code === 0 ? '' : `\n[exit ${code}]`}`))
    })
  })
}

export interface ToolOutcome {
  output: string
  isError: boolean
}

/** Runs one already-approved tool. Never throws: a failure comes back as an error result. */
export async function runTool(name: string, input: Record<string, unknown>, ctx: ToolContext): Promise<ToolOutcome> {
  const ok = (output: string): ToolOutcome => ({ output: cap(output), isError: false })
  const fail = (output: string): ToolOutcome => ({ output, isError: true })
  try {
    switch (name) {
      case 'Read': {
        const r = resolveSafe(ctx.workspace, input['file_path'])
        if (!r.ok) return fail('That path is outside the folder.')
        const st = statSync(r.full)
        if (!st.isFile()) return fail('That is not a file.')
        if (st.size > MAX_FILE_BYTES) return fail('That file is too large to read.')
        const lines = readFileSync(r.full, 'utf8').split(/\r?\n/)
        const from = Math.max(1, Number.isInteger(input['offset']) ? (input['offset'] as number) : 1)
        const count = Number.isInteger(input['limit']) && (input['limit'] as number) > 0 ? (input['limit'] as number) : 2000
        return ok(lines.slice(from - 1, from - 1 + count).map((l, i) => `${from + i}\t${l}`).join('\n'))
      }
      case 'Write': {
        const r = resolveSafe(ctx.workspace, input['file_path'])
        if (!r.ok) return fail('That path is outside the folder.')
        const content = str(input['content'])
        if (content.length > MAX_FILE_BYTES) return fail('That content is too large to write.')
        mkdirSync(path.dirname(r.full), { recursive: true })
        writeFileSync(r.full, content)
        return ok(`Wrote ${r.rel}`)
      }
      case 'Edit': {
        const r = resolveSafe(ctx.workspace, input['file_path'])
        if (!r.ok) return fail('That path is outside the folder.')
        const oldText = str(input['old_string'])
        if (!oldText) return fail('old_string is empty.')
        const text = readFileSync(r.full, 'utf8')
        const count = text.split(oldText).length - 1
        if (count !== 1) return fail(count === 0 ? 'old_string was not found.' : `old_string occurs ${count} times; make it unique.`)
        writeFileSync(r.full, text.replace(oldText, () => str(input['new_string'])))
        return ok(`Edited ${r.rel}`)
      }
      case 'Glob': {
        const pattern = str(input['pattern'])
        if (!pattern || pattern.includes('..')) return fail('Give a pattern inside the folder.')
        const re = globToRegExp(pattern)
        const base = resolveSafe(ctx.workspace, '.')
        if (!base.ok) return fail('Folder not available.')
        const found: string[] = []
        walk(base.full, (f) => {
          const rel = path.relative(base.full, f).split(path.sep).join('/')
          if (re.test(rel)) found.push(rel)
          return found.length >= 500
        })
        return ok(found.length ? found.sort().join('\n') : 'No files matched.')
      }
      case 'Grep': {
        let re: RegExp
        try {
          re = new RegExp(str(input['pattern']))
        } catch {
          return fail('That is not a valid regular expression.')
        }
        const start = resolveSafe(ctx.workspace, input['path'] === undefined ? '.' : input['path'])
        if (!start.ok) return fail('That path is outside the folder.')
        const hits: string[] = []
        const scan = (file: string): boolean => {
          try {
            if (statSync(file).size > MAX_FILE_BYTES) return false
            const text = readFileSync(file, 'utf8')
            if (text.includes('\0')) return false
            text.split(/\r?\n/).forEach((l, i) => {
              if (hits.length < 200 && re.test(l)) hits.push(`${path.relative(start.full, file) || path.basename(file)}:${i + 1}:${l.slice(0, 300)}`)
            })
          } catch {
            // Unreadable file: skipped.
          }
          return hits.length >= 200
        }
        if (statSync(start.full).isFile()) scan(start.full)
        else walk(start.full, scan)
        return ok(hits.length ? hits.join('\n') : 'No matches.')
      }
      case 'Bash':
      case 'PowerShell': {
        const command = str(input['command'])
        if (!command) return fail('No command given.')
        return ok(await runShell(command, ctx))
      }
      case 'WebFetch': {
        const r = await fetchPage(input['url'], ctx.signal)
        return r.ok ? ok(r.text) : fail(`Could not read the page: ${r.reason}.`)
      }
      default:
        return fail(`Unknown tool ${name}.`)
    }
  } catch (e) {
    return fail(`The tool failed: ${(e as Error).message.replace(/[A-Za-z]:\\[^\s'"]*/g, '<path>')}`)
  }
}
