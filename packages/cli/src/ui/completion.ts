/**
 * `@file` completion without an external binary.
 *
 * pi's `CombinedAutocompleteProvider` uses `fd` for fuzzy `@` paths. `fd` is
 * not something we want to ship or download, so when it is missing we wrap the
 * provider with a small directory walker that skips the usual noise
 * (`node_modules`, `.git`, `dist`, ...). Slash commands and plain path
 * completion still go through pi-tui.
 */

import type { Dirent } from 'node:fs'
import { existsSync, readdirSync } from 'node:fs'
import { join, relative, sep } from 'node:path'
import type { AutocompleteItem, AutocompleteProvider, AutocompleteSuggestions } from '@earendil-works/pi-tui'

const IGNORED = new Set(['node_modules', '.git', 'dist', 'release', '.fibona', 'coverage', '.next', '.cache'])
const MAX_ENTRIES = 4000
const MAX_DEPTH = 6

interface Entry {
  path: string
  isDirectory: boolean
}

function walk(root: string): Entry[] {
  const out: Entry[] = []
  const stack: Array<{ dir: string; depth: number }> = [{ dir: root, depth: 0 }]
  while (stack.length > 0 && out.length < MAX_ENTRIES) {
    const next = stack.pop()
    if (!next) break
    let entries: Dirent[]
    try {
      entries = readdirSync(next.dir, { withFileTypes: true })
    } catch {
      continue
    }
    for (const entry of entries) {
      if (out.length >= MAX_ENTRIES) break
      if (entry.name.startsWith('.') || IGNORED.has(entry.name)) continue
      const full = join(next.dir, entry.name)
      const isDirectory = entry.isDirectory()
      out.push({ path: relative(root, full).split(sep).join('/'), isDirectory })
      if (isDirectory && next.depth < MAX_DEPTH) stack.push({ dir: full, depth: next.depth + 1 })
    }
  }
  return out
}

function score(path: string, query: string): number {
  if (!query) return 1
  const haystack = path.toLowerCase()
  const needle = query.toLowerCase()
  const index = haystack.indexOf(needle)
  if (index === -1) {
    // Subsequence match: "pkgc" finds "packages/cli".
    let cursor = 0
    for (const char of needle) {
      cursor = haystack.indexOf(char, cursor)
      if (cursor === -1) return 0
      cursor += 1
    }
    return 1
  }
  return 10 + Math.max(0, 8 - index) + (path.split('/').length === 1 ? 3 : 0)
}

export class AtFileAutocomplete implements AutocompleteProvider {
  private cache: { at: number; entries: Entry[] } | undefined

  constructor(
    private readonly basePath: string,
    private readonly fallback: AutocompleteProvider,
  ) {}

  private entries(): Entry[] {
    const now = Date.now()
    if (this.cache && now - this.cache.at < 2000) return this.cache.entries
    const entries = walk(this.basePath)
    this.cache = { at: now, entries }
    return entries
  }

  async getSuggestions(
    lines: string[],
    cursorLine: number,
    cursorCol: number,
    options: { signal: AbortSignal; force?: boolean },
  ): Promise<AutocompleteSuggestions | null> {
    const line = lines[cursorLine] ?? ''
    const before = line.slice(0, cursorCol)
    // Only handle a bare `@token` at a boundary; leave paths and commands to pi-tui.
    const match = /(?:^|\s)@([^\s@]*)$/.exec(before)
    if (!match) return this.fallback.getSuggestions(lines, cursorLine, cursorCol, options)

    const query = match[1] ?? ''
    const items: AutocompleteItem[] = this.entries()
      .map((entry) => ({ entry, score: score(entry.path, query) }))
      .filter((item) => item.score > 0)
      .sort((a, b) => b.score - a.score || a.entry.path.length - b.entry.path.length)
      .slice(0, 20)
      .map(({ entry }) => ({
        value: `@${entry.path}${entry.isDirectory ? '/' : ''}`,
        label: `${entry.path.split('/').pop() ?? entry.path}${entry.isDirectory ? '/' : ''}`,
        description: entry.path,
      }))

    if (items.length === 0) return null
    return { items, prefix: `@${query}` }
  }

  applyCompletion(
    lines: string[],
    cursorLine: number,
    cursorCol: number,
    item: AutocompleteItem,
    prefix: string,
  ): { lines: string[]; cursorLine: number; cursorCol: number } {
    // Slash commands and plain paths carry their own apply rules (the slash
    // command completion re-adds the leading "/" and a space). Only "@" tokens
    // belong to this wrapper.
    if (!prefix.startsWith('@')) {
      return this.fallback.applyCompletion(lines, cursorLine, cursorCol, item, prefix)
    }
    const line = lines[cursorLine] ?? ''
    const before = line.slice(0, cursorCol - prefix.length)
    const after = line.slice(cursorCol)
    const next = [...lines]
    next[cursorLine] = before + item.value + after
    return { lines: next, cursorLine, cursorCol: (before + item.value).length }
  }
}

/** Look up a binary on PATH without spawning anything. */
export function findExecutable(name: string, env: NodeJS.ProcessEnv = process.env): string | undefined {
  const path = env.PATH ?? ''
  const separator = process.platform === 'win32' ? ';' : ':'
  const extensions = process.platform === 'win32' ? ['.exe', '.cmd', ''] : ['']
  for (const dir of path.split(separator)) {
    if (!dir) continue
    for (const extension of extensions) {
      const candidate = join(dir, `${name}${extension}`)
      if (existsSync(candidate)) return candidate
    }
  }
  return undefined
}
