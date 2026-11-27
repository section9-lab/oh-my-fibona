/**
 * `fibona update` — reinstall from the latest GitHub Release.
 *
 * Packages live on GitHub Releases, not npm, so there is no registry to query
 * for "latest". We ask the GitHub API for the newest release tag, then rerun the
 * package manager that installed us against the stable asset URL:
 *
 *   https://github.com/<repo>/releases/latest/download/oh-my-fibona.tgz
 *
 * The stable asset name is why the README never needs a version bump.
 */

import { execFileSync } from 'node:child_process'
import { existsSync, realpathSync } from 'node:fs'
import { join } from 'node:path'

export const REPO = 'section9-lab/oh-my-fibona'
export const LATEST_ASSET = `https://github.com/${REPO}/releases/latest/download/oh-my-fibona.tgz`
const RELEASE_API = `https://api.github.com/repos/${REPO}/releases/latest`

export type Installer = 'npm' | 'bun' | 'dev' | 'unknown'
export type PackageManager = 'npm' | 'bun'

export interface DetectOptions {
  binPath?: string
  env?: NodeJS.ProcessEnv
  realpath?: (path: string) => string
  exists?: (path: string) => boolean
}

/** Which package manager owns this executable. Pure enough to unit test. */
export function detectInstaller(options: DetectOptions = {}): Installer {
  const env = options.env ?? process.env
  const raw = options.binPath ?? process.argv[1] ?? ''
  if (!raw) return 'unknown'

  const realpath = options.realpath ?? ((path: string) => realpathSync(path))
  const exists = options.exists ?? existsSync

  let resolved = raw
  try {
    resolved = realpath(raw)
  } catch {
    // A missing symlink still lets us guess from the raw path.
  }
  const path = resolved.replace(/\\/g, '/')

  if (path.includes('/.bun/install/global/') || path.includes('/install/global/node_modules/')) return 'bun'
  if (env.BUN_INSTALL) {
    const bunRoot = env.BUN_INSTALL.replace(/\\/g, '/').replace(/\/+$/, '')
    if (path.startsWith(`${bunRoot}/`)) return 'bun'
  }
  if (path.includes('/node_modules/oh-my-fibona/')) return 'npm'

  // A checkout linked with `npm link -w` or `bun link`: do not overwrite it.
  const marker = '/packages/cli/dist/'
  if (path.includes(marker)) {
    const repoRoot = path.slice(0, path.indexOf(marker))
    if (exists(join(repoRoot, '.git'))) return 'dev'
  }

  return 'unknown'
}

/** Semver comparison without a dependency. Prereleases sort below releases. */
export function compareVersions(a: string, b: string): number {
  const parse = (value: string) => {
    const [core = '', pre = ''] = value.replace(/^v/, '').split('-', 2)
    const [major = 0, minor = 0, patch = 0] = core.split('.').map((part) => Number.parseInt(part, 10) || 0)
    return { major, minor, patch, pre }
  }
  const left = parse(a)
  const right = parse(b)
  for (const key of ['major', 'minor', 'patch'] as const) {
    if (left[key] !== right[key]) return left[key] > right[key] ? 1 : -1
  }
  if (left.pre === right.pre) return 0
  if (!left.pre) return 1
  if (!right.pre) return -1
  return left.pre > right.pre ? 1 : -1
}

export interface LatestRelease {
  version: string
  url: string
}

export async function fetchLatestRelease(fetchImpl: typeof fetch = fetch): Promise<LatestRelease> {
  const response = await fetchImpl(RELEASE_API, {
    headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'oh-my-fibona' },
    signal: AbortSignal.timeout(10_000),
  })
  if (!response.ok) throw new Error(`GitHub API returned ${response.status} ${response.statusText}`)
  const data = (await response.json()) as { tag_name?: unknown }
  if (typeof data.tag_name !== 'string' || !data.tag_name) throw new Error('latest release has no tag_name')
  return { version: data.tag_name.replace(/^v/, ''), url: LATEST_ASSET }
}

export interface UpdateOptions {
  check?: boolean
  force?: boolean
  manager?: PackageManager
  currentVersion: string
  fetchImpl?: typeof fetch
}

/** Returns a process exit code. */
export async function runUpdate(options: UpdateOptions): Promise<number> {
  let latest: LatestRelease
  try {
    latest = await fetchLatestRelease(options.fetchImpl)
  } catch (error) {
    process.stderr.write(`fibona: could not check for updates: ${(error as Error).message}\n`)
    process.stderr.write(`Install manually: npm install -g ${LATEST_ASSET}\n`)
    return 1
  }

  process.stdout.write(`current ${options.currentVersion} · latest ${latest.version}\n`)

  if (compareVersions(options.currentVersion, latest.version) >= 0 && !options.force) {
    process.stdout.write('Already up to date.\n')
    return 0
  }
  if (options.check) {
    process.stdout.write('Update available: run `fibona update`.\n')
    return 0
  }

  const installer = options.manager ?? detectInstaller()
  if (installer === 'dev') {
    process.stderr.write('This is a linked development install; update the repository instead.\n')
    process.stderr.write(`Or force a global install: npm install -g ${LATEST_ASSET}\n`)
    return 1
  }
  if (installer === 'unknown') {
    process.stderr.write('Could not tell whether npm or Bun installed this copy.\n')
    process.stderr.write(`Update manually: npm install -g ${LATEST_ASSET}\n`)
    return 1
  }

  const command = installer === 'bun' ? 'bun' : 'npm'
  const args = installer === 'bun' ? ['add', '-g', LATEST_ASSET] : ['install', '-g', LATEST_ASSET]
  process.stdout.write(`running ${command} ${args.join(' ')}\n`)
  try {
    execFileSync(command, args, { stdio: 'inherit', shell: process.platform === 'win32' })
  } catch {
    process.stderr.write(`Update failed. Run it yourself: ${command} ${args.join(' ')}\n`)
    return 1
  }
  process.stdout.write(`Updated to ${latest.version}. Restart fibona.\n`)
  return 0
}
