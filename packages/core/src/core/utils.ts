/** Small platform-neutral helpers. */

import type { Logger, LogSink } from './types.js'

/** `uuid4().hex`-style id. These are ids, not secrets. */
export const uuid = (): string => Array.from({ length: 32 }, () => ((Math.random() * 16) | 0).toString(16)).join('')

/** One run id; each cell gets a logger stamping the run and its cell number. */
export function runLogger(sink?: LogSink): (cell: number) => Logger {
  const runId = uuid()
  return (cell) =>
    sink &&
    ((event, data) => {
      sink({ time: new Date().toISOString(), run_id: runId, cell, event, ...data })
    })
}

/** `traceback.format_exception`-ish: message, stack, causes. */
export function formatError(error: unknown): string {
  if (!(error instanceof Error)) return `Uncaught ${String(error)}`
  const head = String(error)
  const stack = error.stack ?? ''
  const body = stack.startsWith(head) ? stack : `${head}\n${stack}`.trim()
  return error.cause === undefined ? body : `${body}\n\nCaused by: ${formatError(error.cause)}`
}

/** Format a value the way `print` should. */
export function formatValue(value: unknown): string {
  if (typeof value === 'string') return value
  if (value instanceof Error) return formatError(value)
  try {
    return JSON.stringify(value) ?? String(value)
  } catch {
    return String(value)
  }
}

/**
 * Provider failures the agent cannot repair by asking again.
 *
 * pi-ai hands failures back as text, not as an error object: `formatProviderError`
 * renders `"400: {body}"` or `"Prefix (400): ..."` and `SessionEnv` keeps only the
 * formatted string, so the status has to be read back out of the message.
 */
export function isFatalModelError(error: unknown): boolean {
  const message = String((error as { message?: unknown })?.message ?? error)
  const status = error as { status?: unknown; statusCode?: unknown }
  const code =
    typeof status.statusCode === 'number'
      ? status.statusCode
      : typeof status.status === 'number'
        ? status.status
        : statusFromMessage(message)
  if (code !== undefined) {
    // 408 (timeout) and 429 (rate limit) are worth another attempt; other 4xx are not.
    if (code === 408 || code === 429) return false
    return code >= 400 && code < 500
  }
  return /\b(401|403)\b|unauthori[sz]ed|invalid api key|authentication/i.test(message)
}

/** First line only, so a status inside a response body cannot be mistaken for the request's. */
const HTTP_STATUS = /^(?:Error: )?(?:[^(]{0,80}\()?([45]\d\d)\)?:/

function statusFromMessage(message: string): number | undefined {
  const match = HTTP_STATUS.exec(message.split('\n', 1)[0] ?? '')
  return match ? Number(match[1]) : undefined
}
