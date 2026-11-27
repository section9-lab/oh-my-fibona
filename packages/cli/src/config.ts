/** User configuration and paths. Everything lives under `~/.fibona` (or `$FIBONA_HOME`). */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

export interface FibonaConfig {
  /** `provider/model`, e.g. `anthropic/claude-sonnet-4-5`. */
  model?: string
  /** Default thinking level: none | minimal | low | medium | high | xhigh | max. */
  reasoning?: string
  /** Minimum thinking level; requests below it are raised. */
  lowestReasoning?: string
  maxFailures?: number
  maxRepairs?: number
  /** Show the full cell code and output instead of collapsed cards. */
  verbose?: boolean
}

export function fibonaHome(env: NodeJS.ProcessEnv = process.env): string {
  return env.FIBONA_HOME?.trim() || join(homedir(), '.fibona')
}

export function configPath(): string {
  return join(fibonaHome(), 'config.json')
}

export function authPath(): string {
  return join(fibonaHome(), 'auth.json')
}

export function loadConfig(): FibonaConfig {
  const path = configPath()
  if (!existsSync(path)) return {}
  try {
    const parsed = JSON.parse(readFileSync(path, 'utf8')) as unknown
    return parsed && typeof parsed === 'object' ? parsed : {}
  } catch {
    return {}
  }
}

export function saveConfig(config: FibonaConfig): void {
  mkdirSync(fibonaHome(), { recursive: true })
  writeFileSync(configPath(), `${JSON.stringify(config, null, 2)}\n`, { mode: 0o600 })
}

/** `$FIBONA_MODEL` overrides the file; `--model` overrides both. */
export function modelPreference(config: FibonaConfig): string | undefined {
  return process.env.FIBONA_MODEL?.trim() || config.model
}

/** Reuse pi's credentials when the user already has them; never write to that file. */
export function piAuthPath(env: NodeJS.ProcessEnv = process.env): string | undefined {
  const home = env.PI_HOME?.trim()
  const candidate = home ? join(home, 'auth.json') : join(homedir(), '.pi', 'agent', 'auth.json')
  return existsSync(candidate) ? candidate : undefined
}
