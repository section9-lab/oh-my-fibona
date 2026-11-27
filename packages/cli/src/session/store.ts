/**
 * Session records.
 *
 * The transcript is an append-only JSONL file under `.fibona/sessions/` in the
 * working directory. v0.1 records; it does not replay. That is deliberate: a
 * cell's live objects cannot be serialized, and replaying cells would repeat
 * their side effects. `.fibona/bootstrap.js` is the durable hook: code there
 * loads reusable helpers into every new session.
 */

import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { uuid } from '@oh-my-fibona/core'

export type SessionEvent = Record<string, unknown> & { type: string }

export class SessionStore {
  readonly id: string
  readonly path: string
  private closed = false

  private constructor(id: string, path: string) {
    this.id = id
    this.path = path
  }

  static open(options: { cwd: string; model: string; reasoning: string; version: string }): SessionStore {
    const dir = join(options.cwd, '.fibona', 'sessions')
    mkdirSync(dir, { recursive: true })
    const id = uuid()
    const stamp = new Date().toISOString().replace(/[:.]/g, '-').replace('T', '_').slice(0, 19)
    const path = join(dir, `${stamp}-${id.slice(0, 8)}.jsonl`)
    const store = new SessionStore(id, path)
    store.append({
      type: 'session_start',
      id,
      cwd: options.cwd,
      model: options.model,
      reasoning: options.reasoning,
      version: options.version,
      at: new Date().toISOString(),
    })
    return store
  }

  append(event: SessionEvent): void {
    if (this.closed) return
    try {
      appendFileSync(this.path, JSON.stringify(event) + '\n')
    } catch {
      // Losing a log line must not lose the session.
    }
  }

  close(reason: string): void {
    if (this.closed) return
    this.append({ type: 'session_end', reason, at: new Date().toISOString() })
    this.closed = true
  }
}

/** Project-level cell code, loaded before the first model call. */
export function readProjectBootstrap(cwd: string): string | undefined {
  const path = join(cwd, '.fibona', 'bootstrap.js')
  if (!existsSync(path)) return undefined
  try {
    return readFileSync(path, 'utf8')
  } catch {
    return undefined
  }
}
