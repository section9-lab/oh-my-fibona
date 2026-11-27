/**
 * A mind with a session and a memory, alive while the loop runs.
 *
 * This is the same loop as Fibona's `core/agent.py` / `js/src/agent.ts`:
 *
 *   run cell -> the cell may call `call_me` (the model submits the next cell)
 *            -> when the cell finishes, run the submitted cell
 *
 * The host does not drive a tool-call loop. It only executes cells and repairs
 * failures; the program the model writes carries the work forward.
 */

import { SessionEnv, STOPPED } from './env.js'
import type { Mind } from './mind.js'
import type { CellRecord, CellResult, LogSink, ModelObserver, Signal, Submit } from './types.js'
import { formatError, isFatalModelError, runLogger } from './utils.js'

/** The next cell chosen during the current one. Closed when that cell ends. */
export class Slot {
  code: string | null = null
  summary: string | null = null
  closed = false

  submit: Submit = (code, summary) => {
    if (this.closed) throw new Error('This cell has finished; its call_me can no longer choose a cell')
    const replaced = this.summary
    this.code = code // The last submission wins.
    this.summary = summary
    return replaced
  }
}

/** The host's execution records; cells receive copies. */
export class Memory {
  readonly history: CellRecord[] = []

  get cellCount(): number {
    return this.history.length
  }

  record(code: string, summary: string, result: CellResult): void {
    this.history.push({
      code,
      summary,
      output: result.output,
      error: result.error,
      status: result.error !== null ? 'error' : 'completed',
    })
  }

  snapshot(): CellRecord[] {
    return this.history.map((record) => ({ ...record }))
  }
}

export interface AgentOptions {
  maxFailures?: number
  log?: LogSink
  /** Plain functions bound into every cell besides the core four (read, bash, ...). */
  tools?: Record<string, unknown>
}

export interface RunOptions {
  env?: SessionEnv
  onCell?: (number: number, summary: string, code: string) => void
  onResult?: (number: number, result: CellResult) => void
  onEvent?: (event: RunEvent) => void
  observer?: ModelObserver
  /** Hard shutdown (the app is exiting). Ctrl+C is `Agent.stop()`, not this. */
  signal?: Signal
}

export type RunEvent =
  | { type: 'run_start'; bootstrap: string }
  | { type: 'cell_start'; number: number; summary: string; code: string }
  | { type: 'cell_output'; number: number; text: string }
  | { type: 'cell_end'; number: number; result: CellResult }
  | { type: 'run_end'; reason: 'quit' | 'done' | 'incomplete' | 'error' | 'signal' }
  | { type: 'run_error'; error: string }

export class Agent {
  static readonly REPAIR = `
The previous cell failed (its error is in history).
If needed, inspect session variables via Object.keys(globalThis) and history to recover the task and progress.
\`set_next_cell\` is the tool you call while awake; it is not a function inside a cell code.
Every cell must end with quit(), call_me(), or a next cell submitted with set_next_cell.
Repair the failure and continue the program.
`.trim()

  readonly mind: Mind
  private readonly maxFailures: number
  private readonly log: LogSink | undefined
  private readonly tools: Record<string, unknown>
  private controller: AbortController | undefined
  private env: SessionEnv | undefined

  constructor(mind: Mind, options: AgentOptions = {}) {
    this.mind = mind
    this.maxFailures = options.maxFailures ?? 5
    this.log = options.log
    this.tools = options.tools ?? {}
  }

  /**
   * Stop the running cell: cancel its in-flight model request, and let the
   * session's own `stop()` reject the call the cell is awaiting. The next wake
   * asks the user for a message, exactly as Fibona's STOP bootstrap does.
   */
  stop(): void {
    try {
      this.controller?.abort(new Error(STOPPED))
    } catch {
      // Abort listeners may throw the reason; stopping must not throw into the host's key handler.
    }
    const stop = this.env?.scope.stop
    if (typeof stop === 'function') {
      try {
        ;(stop as () => void)()
      } catch {
        // A stop hook that throws must not break the app.
      }
    }
  }

  /** Execute `bootstrapCell` verbatim, then run the cells its program selects. */
  async run(bootstrapCell: string, options: RunOptions = {}): Promise<void> {
    const env = options.env ?? new SessionEnv()
    this.env = env
    const observer = options.observer
    const logger = runLogger(this.log)
    const memory = new Memory()
    const emit = options.onEvent

    let code = bootstrapCell
    let summary = 'Run the bootstrap cell.'
    let failures = 0

    emit?.({ type: 'run_start', bootstrap: bootstrapCell })

    for (;;) {
      if (options.signal?.aborted) {
        emit?.({ type: 'run_end', reason: 'signal' })
        return
      }
      const slot = new Slot()
      const current: CellRecord = { code, summary, output: '', error: null, status: 'running' }
      const cellLogger = logger(memory.cellCount)
      let quitting = false

      env.resetStop()
      const controller = new AbortController()
      this.controller = controller
      const signal = controller.signal

      env.bind({
        call_me: (input?: unknown, params?: Record<string, unknown>) =>
          this.mind.wake(input, params, { submit: slot.submit, logger: cellLogger, signal, observer }),
        call_llm_api: (input: unknown, params?: Record<string, unknown>) =>
          this.mind.query(input, params, { logger: cellLogger, signal, observer }),
        quit: () => {
          quitting = true
          const error = new Error('Quit')
          error.name = 'Quit'
          throw error
        },
        history: [...memory.snapshot(), current],
        // The tool is for the model while it is awake, not a function in cell code.
        set_next_cell: () => {
          throw new Error(
            'set_next_cell is a tool you call while awake, not a function in a cell. ' +
              'Submit the next cell through call_me.',
          )
        },
        ...this.tools,
      })

      emit?.({ type: 'cell_start', number: memory.cellCount, summary, code })
      options.onCell?.(memory.cellCount, summary, code)

      const result = await env.execute(code, {
        logger: cellLogger,
        summary,
        signal,
        onOutput: (text) => {
          current.output += text
          emit?.({ type: 'cell_output', number: memory.cellCount, text })
        },
      })

      slot.closed = true
      this.controller = undefined
      if (quitting) {
        result.quit = true
        result.error = null
      }
      current.output = result.output
      current.error = result.error
      current.status = result.error !== null ? 'error' : 'completed'
      cellLogger?.('cell_result', { ...result })
      emit?.({ type: 'cell_end', number: memory.cellCount, result })
      options.onResult?.(memory.cellCount, result)

      if (result.quit) {
        emit?.({ type: 'run_end', reason: 'quit' })
        return
      }
      memory.record(code, summary, result)

      if (result.error === null) {
        failures = 0
        const nextCode = slot.code
        if (nextCode === null) {
          // A missing next cell is a stop condition, not a protocol failure to repair.
          // Repairing it turns a greeting into a five-cell loop.
          emit?.({ type: 'run_end', reason: result.output.trim() ? 'done' : 'incomplete' })
          return
        }
        code = nextCode
        summary = slot.summary ?? ''
        continue
      }

      // A provider/auth failure cannot be repaired by asking the same model again.
      if (isFatalModelError(result.error)) {
        emit?.({ type: 'run_error', error: result.error })
        emit?.({ type: 'run_end', reason: 'error' })
        throw new Error(result.error)
      }

      failures += 1
      if (failures >= this.maxFailures) {
        const message = `${this.maxFailures} cells failed in a row; last error:\n${result.error.slice(-4000)}`
        emit?.({ type: 'run_error', error: message })
        emit?.({ type: 'run_end', reason: 'error' })
        throw new Error(message)
      }

      const message = JSON.stringify(
        {
          bootstrap_cell: bootstrapCell,
          code: code.slice(0, 24000),
          error: result.error.slice(-8000),
        },
        null,
        2,
      )
      code = `response = await call_me(${JSON.stringify(`${Agent.REPAIR}\n\n${message}`)})\nprint(response.output_text)`
      summary = result.error.includes(STOPPED) ? 'Wait for the user after a stop.' : 'Repair the failed cell.'
    }
  }
}

export { formatError }
