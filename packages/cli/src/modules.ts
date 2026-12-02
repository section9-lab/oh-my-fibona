/**
 * Workspace-rooted module loading for the Node/Bun CLI host.
 *
 * Cells are AsyncFunction bodies, not modules, so `require` is not in scope and
 * a bare `import()` would resolve from the CLI bundle. This host binds
 * `require` and `importModule` into the session and resolves both from the
 * user's working directory. The core stays unaware of Node/Bun.
 */

import { existsSync, readFileSync, realpathSync } from 'node:fs'
import { createRequire, isBuiltin } from 'node:module'
import { isAbsolute, join, relative, resolve as resolvePath } from 'node:path'
import { pathToFileURL } from 'node:url'
import type { SessionEnv } from '@oh-my-fibona/core'

export interface CellModules {
  /** Load CommonJS, JSON, or a Node builtin. Resolution is rooted at the workspace. */
  require(specifier: string): unknown
  /** Load ESM or a package. Resolution is rooted at the workspace. */
  import(specifier: string): Promise<unknown>
}

export interface NodeModuleHostOptions {
  cwd: string
}

export class NodeModuleHost implements CellModules {
  readonly cwd: string
  private readonly requireFromCwd: NodeRequire

  constructor(options: NodeModuleHostOptions) {
    this.cwd = resolvePath(options.cwd)
    // A package.json is not required to exist; createRequire only needs a
    // stable path to use as the resolution base.
    this.requireFromCwd = createRequire(join(this.cwd, 'package.json'))
  }

  require(specifier: string): unknown {
    if (this.isBuiltin(specifier)) return this.requireFromCwd(specifier)
    return this.requireFromCwd(this.resolveWorkspacePath(specifier))
  }

  import(specifier: string): Promise<unknown> {
    if (this.isBuiltin(specifier)) return import(specifier)
    return import(pathToFileURL(this.resolveImportTarget(specifier)).href)
  }

  /** Resolve from the workspace, never from the CLI bundle. */
  private resolveWorkspacePath(specifier: string): string {
    const isPath = specifier.startsWith('.') || isAbsolute(specifier)
    if (isPath) {
      const target = resolvePath(this.cwd, specifier)
      this.assertInsideWorkspace(target)
      return target
    }

    let target: string
    try {
      target = this.requireFromCwd.resolve(specifier)
    } catch (error) {
      throw new Error(`Cannot resolve module '${specifier}' from workspace ${this.cwd}: ${(error as Error).message}`, {
        cause: error,
      })
    }
    // Packages live under the workspace. Keep the resolved path as-is so pnpm
    // and Bun's store symlinks continue to work.
    return target
  }

  /**
   * Prefer the require entry, then fall back to the package's `import` entry.
   * `require.resolve` fails on packages whose exports only define `import`;
   * parsing the manifest by hand avoids relying on a runtime-specific resolver.
   */
  private resolveImportTarget(specifier: string): string {
    const isPath = specifier.startsWith('.') || isAbsolute(specifier)
    if (isPath) return this.resolveWorkspacePath(specifier)

    try {
      return this.requireFromCwd.resolve(specifier)
    } catch (error) {
      const entry = this.resolveExportEntry(specifier)
      if (entry !== undefined) return entry
      throw new Error(`Cannot resolve module '${specifier}' from workspace ${this.cwd}: ${(error as Error).message}`, {
        cause: error,
      })
    }
  }

  private resolveExportEntry(specifier: string): string | undefined {
    const parts = splitPackageSpecifier(specifier)
    if (parts === undefined) return undefined
    const paths = this.requireFromCwd.resolve.paths(specifier) ?? []
    for (const searchPath of paths) {
      const packageDir = join(searchPath, parts.name)
      const manifestPath = join(packageDir, 'package.json')
      if (!existsSync(manifestPath)) continue
      const manifest = readManifest(manifestPath)
      if (manifest === undefined) continue
      const entry = packageEntry(manifest, parts.subpath)
      if (entry === undefined) continue
      try {
        return this.requireFromCwd.resolve(resolvePath(packageDir, entry))
      } catch {
        // Try the next package location.
      }
    }
    return undefined
  }

  private assertInsideWorkspace(target: string): void {
    const lexical = relative(this.cwd, target)
    if (lexical !== '' && !lexical.startsWith('..') && !isAbsolute(lexical)) {
      if (existsSync(target)) {
        const real = realpathSync(target)
        const realRelative = relative(realpathSync(this.cwd), real)
        if (realRelative !== '' && (realRelative.startsWith('..') || isAbsolute(realRelative))) {
          throw new Error(`Module path '${target}' escapes the workspace`)
        }
      }
      return
    }
    throw new Error(`Module path '${target}' escapes the workspace`)
  }

  private isBuiltin(specifier: string): boolean {
    return specifier.startsWith('node:') || isBuiltin(specifier)
  }
}

const CONDITIONS = ['import', 'node', 'default', 'module', 'require'] as const

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function readManifest(path: string): Record<string, unknown> | undefined {
  try {
    const parsed: unknown = JSON.parse(readFileSync(path, 'utf8'))
    return isRecord(parsed) ? parsed : undefined
  } catch {
    return undefined
  }
}

function splitPackageSpecifier(specifier: string): { name: string; subpath: string } | undefined {
  const parts = specifier.split('/')
  if (specifier.startsWith('@')) {
    const scope = parts[0]
    const name = parts[1]
    if (scope === undefined || name === undefined) return undefined
    return { name: `${scope}/${name}`, subpath: parts.slice(2).join('/') }
  }
  const name = parts[0]
  if (name === undefined || name === '') return undefined
  return { name, subpath: parts.slice(1).join('/') }
}

/** Resolve one exports value for a root (`''`) or wildcard subpath. */
function pickExport(value: unknown, subpath: string): string | undefined {
  if (typeof value === 'string') return value
  if (Array.isArray(value)) {
    for (const item of value) {
      const selected = pickExport(item, subpath)
      if (selected !== undefined) return selected
    }
    return undefined
  }
  if (!isRecord(value)) return undefined

  const keys = Object.keys(value)
  const isSubpathMap = keys.some((key) => key === '.' || key.startsWith('./'))
  if (isSubpathMap) {
    if (subpath === '') return pickExport(value['.'], '')
    const target = `./${subpath}`
    const exact = value[target]
    if (exact !== undefined) return pickExport(exact, '')
    for (const key of keys) {
      if (!key.includes('*')) continue
      const prefix = key.slice(0, key.indexOf('*'))
      const suffix = key.slice(key.indexOf('*') + 1)
      if (!target.startsWith(prefix) || !target.endsWith(suffix)) continue
      const middle = target.slice(prefix.length, target.length - suffix.length)
      return replaceWildcard(value[key], middle)
    }
    return undefined
  }

  for (const condition of CONDITIONS) {
    const selected = pickExport(value[condition], subpath)
    if (selected !== undefined) return selected
  }
  return undefined
}

/** Replace `*` in a wildcard exports target, including nested conditions. */
function replaceWildcard(value: unknown, middle: string): string | undefined {
  if (typeof value === 'string') return value.replaceAll('*', middle)
  if (Array.isArray(value)) {
    for (const item of value) {
      const selected = replaceWildcard(item, middle)
      if (selected !== undefined) return selected
    }
    return undefined
  }
  if (!isRecord(value)) return undefined
  for (const condition of CONDITIONS) {
    const selected = replaceWildcard(value[condition], middle)
    if (selected !== undefined) return selected
  }
  return undefined
}

/** The package's root or subpath entry, preferring `exports`. */
function packageEntry(manifest: Record<string, unknown>, subpath: string): string | undefined {
  if (manifest.exports !== undefined) return pickExport(manifest.exports, subpath)
  if (subpath !== '') return undefined
  for (const key of ['module', 'main'] as const) {
    const value = manifest[key]
    if (typeof value === 'string') return value
  }
  return undefined
}

/** Bind the host's module loader into a session. */
export function bindCellModules(env: Pick<SessionEnv, 'bind'>, modules: CellModules): void {
  env.bind({
    require: (specifier: string) => modules.require(specifier),
    importModule: (specifier: string) => modules.import(specifier),
  })
}

export function createNodeModuleHost(options: NodeModuleHostOptions): NodeModuleHost {
  return new NodeModuleHost(options)
}
