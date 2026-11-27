/**
 * Tools as plain functions, not tool schemas.
 *
 * Fibona cells are code, so the useful integration is not "register a tool" but
 * "put a function in scope". These wrap the same operations pi's coding agent
 * offers, without the function-calling layer.
 */

import { spawn } from 'node:child_process'
import { mkdir, readFile, readdir, stat, writeFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'

export interface ToolOptions {
  cwd: string
  /** Called with streamed command output, when the host wants to show it live. */
  onOutput?: (text: string) => void
  maxOutputChars?: number
}

const MAX_OUTPUT = 40_000

export interface BashResult {
  stdout: string
  stderr: string
  exitCode: number | null
  timedOut: boolean
  durationMs: number
}

export interface ListEntry {
  name: string
  type: 'file' | 'directory' | 'other'
  size: number
}

function absolute(cwd: string, path: string): string {
  return resolve(cwd, path)
}

function truncate(text: string, limit = MAX_OUTPUT): string {
  if (text.length <= limit) return text
  return `${text.slice(0, limit / 2)}\n\n… [${text.length - limit} characters omitted] …\n\n${text.slice(-limit / 2)}`
}

export function createTools(options: ToolOptions): Record<string, unknown> {
  const cwd = options.cwd
  const max = options.maxOutputChars ?? MAX_OUTPUT

  const read = async (
    path: string,
    opts: { offset?: number; limit?: number } = {},
  ): Promise<string> => {
    const text = await readFile(absolute(cwd, path), 'utf8')
    if (opts.offset === undefined && opts.limit === undefined) return truncate(text, max)
    const lines = text.split('\n')
    const start = Math.max(0, (opts.offset ?? 1) - 1)
    const end = opts.limit === undefined ? lines.length : start + opts.limit
    return truncate(lines.slice(start, end).join('\n'), max)
  }

  const write = async (path: string, content: string): Promise<{ path: string; bytes: number }> => {
    const file = absolute(cwd, path)
    await mkdir(dirname(file), { recursive: true })
    const data = typeof content === 'string' ? content : String(content)
    await writeFile(file, data, 'utf8')
    return { path, bytes: Buffer.byteLength(data) }
  }

  const edit = async (
    path: string,
    oldText: string,
    newText: string,
    opts: { replaceAll?: boolean } = {},
  ): Promise<{ path: string; replacements: number }> => {
    const file = absolute(cwd, path)
    const before = await readFile(file, 'utf8')
    const count = oldText === '' ? 0 : before.split(oldText).length - 1
    if (count === 0) throw new Error(`edit: text not found in ${path}`)
    if (count > 1 && !opts.replaceAll) {
      throw new Error(`edit: text occurs ${count} times in ${path}; include more context or pass {replaceAll: true}`)
    }
    const after = opts.replaceAll ? before.split(oldText).join(newText) : before.replace(oldText, newText)
    await writeFile(file, after, 'utf8')
    return { path, replacements: opts.replaceAll ? count : 1 }
  }

  const bash = (command: string, opts: { cwd?: string; timeoutMs?: number; env?: Record<string, string> } = {}) =>
    new Promise<BashResult>((resolvePromise, reject) => {
      const started = Date.now()
      const isWindows = process.platform === 'win32'
      const shell = isWindows ? (process.env.ComSpec ?? 'cmd.exe') : (process.env.SHELL ?? '/bin/bash')
      const args = isWindows ? ['/d', '/s', '/c', command] : ['-lc', command]
      const child = spawn(shell, args, {
        cwd: opts.cwd ? absolute(cwd, opts.cwd) : cwd,
        env: { ...process.env, ...opts.env },
        stdio: ['ignore', 'pipe', 'pipe'],
      })
      let stdout = ''
      let stderr = ''
      let timedOut = false
      const limit = max
      const timer = opts.timeoutMs
        ? setTimeout(() => {
            timedOut = true
            child.kill('SIGKILL')
          }, opts.timeoutMs)
        : undefined

      child.stdout?.on('data', chunk => {
        const text = String(chunk)
        if (stdout.length < limit * 2) stdout += text
        options.onOutput?.(text)
      })
      child.stderr?.on('data', chunk => {
        const text = String(chunk)
        if (stderr.length < limit * 2) stderr += text
        options.onOutput?.(text)
      })
      child.on('error', error => {
        if (timer) clearTimeout(timer)
        reject(error)
      })
      child.on('close', code => {
        if (timer) clearTimeout(timer)
        resolvePromise({
          stdout: truncate(stdout, limit),
          stderr: truncate(stderr, limit),
          exitCode: code,
          timedOut,
          durationMs: Date.now() - started,
        })
      })
    })

  const ls = async (path = '.'): Promise<ListEntry[]> => {
    const dir = absolute(cwd, path)
    const entries = await readdir(dir, { withFileTypes: true })
    const out: ListEntry[] = []
    for (const entry of entries) {
      const type = entry.isDirectory() ? 'directory' : entry.isFile() ? 'file' : 'other'
      let size = 0
      try {
        size = (await stat(resolve(dir, entry.name))).size
      } catch {
        // A broken symlink still lists.
      }
      out.push({ name: entry.name, type, size })
    }
    return out.sort((a, b) => (a.type === b.type ? a.name.localeCompare(b.name) : a.type === 'directory' ? -1 : 1))
  }

  const sleep = (ms: number) => new Promise<void>(resolvePromise => setTimeout(resolvePromise, ms))

  return { read, write, edit, bash, ls, sleep, cwd }
}
