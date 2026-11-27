/** Shared types for the Fibona core. */

/** One JSONL record: what a run's log receives. */
export type LogSink = (record: Record<string, unknown>) => void

/** One cell's logger. */
export type Logger = ((event: string, data: Record<string, unknown>) => void) | undefined

/** Layout of a finished cell, as the model reads it in `history`. */
export interface CellRecord {
  code: string
  summary: string
  output: string
  error: string | null
  status: 'running' | 'completed' | 'error'
}

/** Result of executing one cell. */
export interface CellResult {
  output: string
  error: string | null
  quit: boolean
}

/** Returns the summary of the submission it replaced, if any. */
export type Submit = (code: string, summary: string) => string | null

/** Minimal AbortSignal surface the core needs (kept host-neutral). */
export interface Signal {
  readonly aborted: boolean
  readonly reason?: unknown
  addEventListener(type: 'abort', listener: () => void): void
  removeEventListener(type: 'abort', listener: () => void): void
}

/** Hooks the UI uses to follow a model round without owning the loop. */
export interface ModelObserver {
  /** A request is about to be sent. */
  onRoundStart?: (round: number) => void
  /** Provider-reported reasoning text, streamed. */
  onThinkingDelta?: (text: string) => void
  /** Assistant text, streamed. */
  onTextDelta?: (text: string) => void
  /** The model asked for a tool (including `set_next_cell`). */
  onToolCall?: (name: string, args: unknown) => void
  /** One request finished; `text` is its complete assistant text. */
  onRoundEnd?: (round: number, text: string) => void
  /** Token/cost accounting for one finished request. */
  onUsage?: (usage: { input: number; output: number; cost: number }) => void
  /** A model or tool error surfaced to the cell. */
  onError?: (error: unknown) => void
}
