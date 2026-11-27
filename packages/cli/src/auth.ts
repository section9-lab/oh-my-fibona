/**
 * Credential storage.
 *
 * pi-ai resolves auth through a `CredentialStore`. We keep our own file at
 * `~/.fibona/auth.json` (same shape as pi's), and fall back to reading pi's
 * `~/.pi/agent/auth.json` so an existing pi install can be used immediately.
 *
 * Reads merge: our file wins per provider. Writes (including OAuth refreshes
 * pi-ai performs during `modify`) always land in our file, never in pi's.
 */

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import type { Credential, CredentialInfo, CredentialStore } from '@earendil-works/pi-ai'

type AuthFile = Record<string, Credential>

function readJson(path: string | undefined): AuthFile {
  if (!path || !existsSync(path)) return {}
  try {
    const parsed = JSON.parse(readFileSync(path, 'utf8')) as unknown
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as AuthFile) : {}
  } catch {
    return {}
  }
}

export class JsonAuthStore implements CredentialStore {
  constructor(
    private readonly ownPath: string,
    private readonly fallbackPath?: string,
  ) {}

  private merged(): AuthFile {
    return { ...readJson(this.fallbackPath), ...readJson(this.ownPath) }
  }

  private write(file: AuthFile): void {
    mkdirSync(dirname(this.ownPath), { recursive: true })
    const temp = `${this.ownPath}.${process.pid}.tmp`
    writeFileSync(temp, `${JSON.stringify(file, null, 2)}\n`, { mode: 0o600 })
    renameSync(temp, this.ownPath)
  }

  read(providerId: string): Promise<Credential | undefined> {
    return Promise.resolve(this.merged()[providerId])
  }

  list(): Promise<readonly CredentialInfo[]> {
    return Promise.resolve(
      Object.entries(this.merged()).map(([providerId, credential]) => ({
        providerId,
        type: credential.type,
      })),
    )
  }

  async modify(
    providerId: string,
    fn: (current: Credential | undefined) => Promise<Credential | undefined>,
  ): Promise<Credential | undefined> {
    const current = this.merged()[providerId]
    const next = await fn(current)
    const file = readJson(this.ownPath)
    if (next === undefined) {
      if (providerId in file) {
        delete file[providerId]
        this.write(file)
      }
      return undefined
    }
    if (JSON.stringify(file[providerId]) !== JSON.stringify(next)) {
      file[providerId] = next
      this.write(file)
    }
    return next
  }

  delete(providerId: string): Promise<void> {
    const file = readJson(this.ownPath)
    if (providerId in file) {
      delete file[providerId]
      this.write(file)
    }
    return Promise.resolve()
  }
}

/** Providers with any configured credential, for `fibona auth`. */
export async function configuredProviders(store: JsonAuthStore): Promise<readonly CredentialInfo[]> {
  return store.list()
}
