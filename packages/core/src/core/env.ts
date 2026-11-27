/**
 * The session a cell runs in.
 *
 * Fibona's JS core uses indirect `eval`, so cells share the host's real globals.
 * A terminal app cannot afford that: every agent session and the host itself
 * would write to the same object. This environment gives each session its own
 * scope instead:
 *
 *   Object.create(globalThis)   -> reads fall through to the runtime
 *   with (scope) { ... }        -> bare assignments land in the session
 *   globalThis = scope          -> `globalThis.x = ...` lands in the session
 *
 * Semantics that matter are unchanged: `let`/`const`/`function` stay inside the
 * cell, while assignments and `globalThis.x` persist across cells.
 *
 * This is isolation, not a sandbox: a cell can still reach the real globals
 * (`Function("return globalThis")()`), exactly as Fibona and pi both document.
 * Run untrusted code in a real sandbox.
 */

import { inspect } from 'node:util'
import type { CellResult, Signal } from './types.js'
import { formatError, formatValue } from './utils.js'

export class Quit extends Error {
  override name = 'Quit'
}

/** Raised when a stopped cell's next call happens; the repair cell turns it into a user message. */
export const STOPPED = 'Stopped by the user.'

export type Write = (text: string) => void
export type ReadInput = (prompt?: string) => string | Promise<string>

export interface SessionEnvOptions {
  stdout?: Write
  stderr?: Write
  readInput?: ReadInput
  /** Working directory cells see as `process.cwd()`; defaults to the host's cwd. */
  cwd?: string
}

type AsyncFunctionConstructor = new (...args: string[]) => (...args: unknown[]) => Promise<unknown>

const AsyncFunction = (Object.getPrototypeOf(async () => {}) as { constructor: AsyncFunctionConstructor }).constructor

interface WriteStreamShadow {
  write(chunk: string | Uint8Array): boolean
  isTTY: boolean
  columns: number
  rows: number
  on(): void
  once(): void
  off(): void
  removeListener(): void
}

interface ProcessShadow {
  stdout: WriteStreamShadow
  stderr: WriteStreamShadow
  cwd(): string
}

function abortReason(signal: Signal): Error {
  const reason = signal.reason
  if (reason instanceof Error) return reason
  if (typeof reason === 'string' && reason.length > 0) return new Error(reason)
  return new Error(STOPPED)
}

export class SessionEnv {
  /** The session's globals: own properties are what cells define. */
  readonly scope: Record<string, unknown>
  private readonly stdout: Write
  private readonly stderr: Write
  private readonly readInput: ReadInput
  private readonly cwdPath: string
  private stopped = false
  private cellOut: Write | undefined
  private cellErr: Write | undefined

  constructor(options: SessionEnvOptions = {}) {
    this.stdout = options.stdout ?? ((text: string) => process.stdout.write(text))
    this.stderr = options.stderr ?? ((text: string) => process.stderr.write(text))
    this.readInput =
      options.readInput ??
      (() => {
        throw new Error('No input handler configured for this environment')
      })
    this.cwdPath = options.cwd ?? process.cwd()

    const scope = Object.create(globalThis) as Record<string, unknown>
    this.scope = scope
    // `globalThis` inside a cell means the session, not the runtime's global.
    Object.defineProperty(scope, 'globalThis', { value: scope, enumerable: false, configurable: false })
    Object.defineProperty(scope, 'process', { value: this.processShadow(), enumerable: false, configurable: false })
    Object.defineProperty(scope, 'console', {
      value: this.consoleShadow(),
      enumerable: false,
      configurable: true,
      writable: true,
    })
    Object.defineProperty(scope, 'print', {
      value: (...values: unknown[]) => this.stdout(`${values.map(formatValue).join(' ')}\n`),
      enumerable: true,
      configurable: true,
      writable: true,
    })
  }

  /** Put names into the cells' scope, replacing old ones. */
  bind(names: Record<string, unknown>): void {
    Object.assign(this.scope, names)
  }

  /** Mark a stop; the next `call_me` in the running cell rejects with `STOPPED`. */
  stop(): void {
    this.stopped = true
  }

  get isStopped(): boolean {
    return this.stopped
  }

  resetStop(): void {
    this.stopped = false
  }

  /**
   * Run one cell. Output is captured from `print`, `console`, and
   * `process.stdout/stderr.write`; errors come back as text, not thrown.
   */
  async execute(
    code: string,
    options: {
      onOutput?: Write
      signal?: Signal
      summary?: string
      logger?: (event: string, data: Record<string, unknown>) => void
    } = {},
  ): Promise<CellResult> {
    const onOutput = options.onOutput
    let output = ''
    const emit = (channel: 'stdout' | 'stderr') => (text: string) => {
      output += text
      onOutput?.(text)
      ;(channel === 'stdout' ? this.stdout : this.stderr)(text)
    }
    const out = emit('stdout')
    const err = emit('stderr')
    this.cellOut = out
    this.cellErr = err

    // Rebound every cell, so a cell that replaced them does not persist.
    this.bind({
      input: (prompt = '') => this.readInput(prompt),
      print: (...values: unknown[]) => out(`${values.map(formatValue).join(' ')}\n`),
      console: this.consoleShadow(out, err),
      __cwd__: this.cwdPath,
    })

    let runner: (...args: unknown[]) => Promise<unknown>
    try {
      runner = new AsyncFunction('__scope__', `with (__scope__) {\nreturn await (async () => {\n${code}\n})()\n}`)
    } catch (error) {
      return { output, error: formatError(error), quit: false }
    }

    const signal = options.signal
    let onAbort: (() => void) | undefined
    const aborted = new Promise<never>((_, reject) => {
      if (!signal) return
      onAbort = () => reject(abortReason(signal))
      signal.addEventListener('abort', onAbort)
    })

    try {
      await Promise.race([runner(this.scope), aborted])
      if (signal?.aborted) throw abortReason(signal)
      return { output, error: null, quit: false }
    } catch (error) {
      if (signal?.aborted) return { output, error: STOPPED, quit: false }
      if (error instanceof Quit) return { output, error: null, quit: true }
      return { output, error: formatError(error), quit: false }
    } finally {
      this.cellOut = undefined
      this.cellErr = undefined
      if (onAbort) signal?.removeEventListener('abort', onAbort)
      // The console belongs to the host again once the cell ends.
      this.bind({ console: this.consoleShadow() })
    }
  }

  private processShadow(): ProcessShadow {
    const proc = Object.create(process) as ProcessShadow
    const stream = (write: Write): WriteStreamShadow => ({
      write: (chunk: string | Uint8Array) => {
        write(typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString())
        return true
      },
      isTTY: false,
      columns: process.stdout.columns ?? 80,
      rows: process.stdout.rows ?? 24,
      on: () => undefined,
      once: () => undefined,
      off: () => undefined,
      removeListener: () => undefined,
    })
    Object.defineProperty(proc, 'stdout', {
      value: stream((text) => (this.cellOut ?? this.stdout)(text)),
      enumerable: false,
    })
    Object.defineProperty(proc, 'stderr', {
      value: stream((text) => (this.cellErr ?? this.stderr)(text)),
      enumerable: false,
    })
    Object.defineProperty(proc, 'cwd', { value: () => this.cwdPath, enumerable: false })
    return proc
  }

  private consoleShadow(out: Write = (text) => this.stdout(text), err: Write = (text) => this.stderr(text)) {
    const write =
      (target: Write) =>
      (...values: unknown[]) =>
        target(`${values.map((value) => (typeof value === 'string' ? value : inspect(value))).join(' ')}\n`)
    const noop = () => undefined
    return {
      log: write(out),
      info: write(out),
      debug: write(out),
      warn: write(err),
      error: write(err),
      trace: write(err),
      dir: (value: unknown) => out(`${inspect(value)}\n`),
      table: (value: unknown) => out(`${inspect(value)}\n`),
      group: noop,
      groupEnd: noop,
      time: noop,
      timeEnd: noop,
      timeLog: noop,
      assert: (condition: unknown, ...values: unknown[]) => {
        if (!condition) write(err)('Assertion failed:', ...values)
      },
    }
  }
}
