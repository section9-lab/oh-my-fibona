/**
 * The agent's mind, on pi-ai.
 *
 * Fibona's Python core (`core/agent.py: Mind`) speaks the OpenAI Responses API
 * directly. This port keeps the same public behaviour for cells:
 *
 *   const r = await call_me("...")
 *   print(r.output_text)
 *
 * but sends the request through pi-ai, so every provider pi supports works, the
 * assistant message (including thinking blocks) is replayed faithfully, and the
 * UI can follow text deltas while they stream.
 *
 * The one host tool is still `set_next_cell`: while awake, the model submits the
 * complete next cell and gets a `scheduled` tool result back, exactly as before.
 */

import type {
  Api,
  AssistantMessage,
  Message,
  Model,
  Models,
  ModelThinkingLevel,
  TextContent,
  ThinkingLevel,
  Tool,
  ToolCall,
  ToolResultMessage,
  Usage,
} from '@earendil-works/pi-ai'
import { clampThinkingLevel, getSupportedThinkingLevels } from '@earendil-works/pi-ai'
import { toMessages } from './messages.js'
import type { Logger, ModelObserver, Submit } from './types.js'
import { uuid } from './utils.js'

export const SET_NEXT_CELL: Tool = {
  name: 'set_next_cell',
  description: 'Submit the complete JavaScript cell to run after the current cell finishes, with a short summary.',
  parameters: {
    type: 'object',
    properties: {
      code: { type: 'string', description: 'The complete JavaScript cell to run next.' },
      summary: {
        type: 'string',
        maxLength: 256,
        description: 'One short line describing the intent of the cell.',
      },
    },
    required: ['code', 'summary'],
    additionalProperties: false,
  },
}

/** Fibona's effort names; pi calls `none` "off". */
export const REASONING_EFFORTS = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'] as const
export type ReasoningEffort = (typeof REASONING_EFFORTS)[number]

export interface MindOptions {
  models: Models
  model: Model<Api>
  instructions: string
  lowestReasoningEffort?: ReasoningEffort
  reasoningEffort?: ReasoningEffort
  maxTokens?: number
  /**
   * Conversation id sent with every request (pi-ai `StreamOptions.sessionId`).
   * Provider-neutral: pi-ai turns it into whatever the provider needs — the
   * `x-opencode-session` routing header, `x-session-id` for OpenRouter caching,
   * server-side message threads for Anthropic, session caching for Codex — and
   * providers without such a feature ignore it.
   */
  sessionId?: string
}

export interface WakeHost {
  submit: Submit
  logger?: Logger
  signal?: AbortSignal
  observer?: ModelObserver
}

/** What a cell gets back from `call_me`, shaped like the Responses API object. */
export interface CompatResponse {
  id: string
  model: string
  status: 'completed'
  output_text: string
  output: unknown[]
  usage: {
    input_tokens: number
    output_tokens: number
    total_tokens: number
    cost: number
  }
}

const EMPTY_USAGE: Usage = {
  input: 0,
  output: 0,
  cacheRead: 0,
  cacheWrite: 0,
  totalTokens: 0,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
}

function addUsage(total: Usage, next: Usage | undefined): Usage {
  if (!next) return total
  return {
    input: total.input + next.input,
    output: total.output + next.output,
    cacheRead: total.cacheRead + next.cacheRead,
    cacheWrite: total.cacheWrite + next.cacheWrite,
    totalTokens: total.totalTokens + next.totalTokens,
    cost: {
      input: total.cost.input + next.cost.input,
      output: total.cost.output + next.cost.output,
      cacheRead: total.cost.cacheRead + next.cost.cacheRead,
      cacheWrite: total.cost.cacheWrite + next.cost.cacheWrite,
      total: total.cost.total + next.cost.total,
    },
  }
}

export function assistantText(message: AssistantMessage): string {
  return message.content
    .filter((part): part is TextContent => part.type === 'text')
    .map((part) => part.text)
    .join('')
}

export function reasoningEffortFor(model: Model<Api>, effort: ReasoningEffort): ThinkingLevel | undefined {
  const supported = getSupportedThinkingLevels(model)
  if (supported.length === 0) return undefined
  const target: ModelThinkingLevel = effort === 'none' ? 'off' : effort
  // `clampThinkingLevel` raises/lowers to the nearest level the model supports.
  const level = clampThinkingLevel(model, target)
  return level === 'off' ? undefined : level
}

/** The mind: instructions, model, and the single host tool `set_next_cell`. */
export class Mind {
  readonly instructions: string
  readonly lowestReasoningEffort: ReasoningEffort
  readonly reasoningEffort: ReasoningEffort
  readonly maxTokens: number | undefined
  private catalog: Models
  private current: Model<Api>
  private readonly sessionId: string | undefined

  constructor(options: MindOptions) {
    this.catalog = options.models
    this.current = options.model
    this.sessionId = options.sessionId
    this.lowestReasoningEffort = options.lowestReasoningEffort ?? 'medium'
    this.reasoningEffort = options.reasoningEffort ?? 'medium'
    this.maxTokens = options.maxTokens
    this.instructions =
      options.instructions +
      '\n\n\n## Reasoning effort\n\n' +
      `For \`call_me\`, \`reasoning_effort\` (default) is \`${this.reasoningEffort}\` and ` +
      `\`lowest_reasoning_effort\` (minimum) is \`${this.lowestReasoningEffort}\`. ` +
      'Omitting `reasoning.effort` uses the default. Values below the minimum are raised to it, ' +
      'including the default. Providers that do not support a level receive their closest supported one.'
  }

  get model(): Model<Api> {
    return this.current
  }

  /** Swap the model mid-session (the app's `/model`). */
  setModel(model: Model<Api>): void {
    this.current = model
  }

  /**
   * Wake the mind. Exposed to cells as `call_me`.
   *
   * The returned object contains every round's assistant text in `output_text`
   * and every assistant / tool-result item in `output`, with usage summed.
   */
  async wake(input: unknown = [], params: Record<string, unknown> = {}, host: WakeHost): Promise<CompatResponse> {
    const signal = host.signal
    if (signal?.aborted) throw signal.reason

    const messages = toMessages(input)
    const tools = normalizeTools(params.tools)
    const effort = enforceMinimum(readEffort(params) ?? this.reasoningEffort, this.lowestReasoningEffort)
    const thinkingLevel = reasoningEffortFor(this.current, effort)
    const maxTokens =
      typeof params.max_output_tokens === 'number'
        ? params.max_output_tokens
        : typeof params.maxTokens === 'number'
          ? params.maxTokens
          : this.maxTokens

    const metadata = { request_id: uuid(), started_at: new Date().toISOString(), source: 'call_me' }
    host.logger?.('model_request', {
      ...metadata,
      model: `${this.current.provider}/${this.current.id}`,
      reasoning: thinkingLevel,
      input: messages,
    })

    const outputs: unknown[] = []
    let usage = EMPTY_USAGE
    let round = 0
    let textAll = ''

    for (;;) {
      if (signal?.aborted) throw signal.reason
      host.observer?.onRoundStart?.(round)
      let final: AssistantMessage
      try {
        final = await this.streamRound(
          { systemPrompt: this.instructions, messages, tools: [SET_NEXT_CELL, ...tools] },
          { signal, reasoning: thinkingLevel, maxTokens, observer: host.observer, round },
        )
      } catch (error) {
        host.logger?.('model_error', {
          ...metadata,
          error: errorInfo(error),
          output: outputs,
        })
        if (!signal?.aborted) host.observer?.onError?.(error)
        throw error
      }

      outputs.push(final)
      usage = addUsage(usage, final.usage)
      const roundText = assistantText(final)
      textAll += roundText
      host.observer?.onRoundEnd?.(round, roundText)
      host.observer?.onUsage?.({ input: final.usage.input, output: final.usage.output, cost: final.usage.cost.total })
      host.logger?.('model_response', { ...metadata, round, message: final })
      round += 1

      const call = final.content.find(
        (part): part is ToolCall => part.type === 'toolCall' && part.name === SET_NEXT_CELL.name,
      )
      if (!call) break

      const result: ToolResultMessage = {
        role: 'toolResult',
        toolCallId: call.id,
        toolName: SET_NEXT_CELL.name,
        content: [{ type: 'text', text: runHostTool(call, host.submit) }],
        isError: false,
        timestamp: Date.now(),
      }
      messages.push(final, result)
      outputs.push(result)
    }

    return {
      id: outputs.find((item): item is AssistantMessage => isAssistant(item))?.responseId ?? uuid(),
      model: this.current.id,
      status: 'completed',
      output_text: textAll,
      output: outputs,
      usage: {
        input_tokens: usage.input,
        output_tokens: usage.output,
        total_tokens: usage.totalTokens,
        cost: usage.cost.total,
      },
    }
  }

  /** A plain model call used as a function (cells call it `call_llm_api`). */
  async query(
    input: unknown,
    params: Record<string, unknown> = {},
    host: Pick<WakeHost, 'logger' | 'signal' | 'observer'> = {},
  ): Promise<CompatResponse> {
    if (host.signal?.aborted) throw host.signal.reason
    const messages = toMessages(input)
    const effort = enforceMinimum(readEffort(params) ?? this.reasoningEffort, this.lowestReasoningEffort)
    const thinkingLevel = reasoningEffortFor(this.current, effort)
    const metadata = { request_id: uuid(), started_at: new Date().toISOString(), source: 'call_llm_api' }
    host.logger?.('model_request', {
      ...metadata,
      model: `${this.current.provider}/${this.current.id}`,
      input: messages,
    })
    try {
      const message = await this.streamRound(
        { messages, tools: normalizeTools(params.tools) },
        {
          signal: host.signal,
          reasoning: thinkingLevel,
          maxTokens: typeof params.max_output_tokens === 'number' ? params.max_output_tokens : this.maxTokens,
          observer: host.observer,
          round: 0,
        },
      )
      host.logger?.('model_response', { ...metadata, message })
      return compatOf([message])
    } catch (error) {
      host.logger?.('model_error', { ...metadata, error: errorInfo(error) })
      throw error
    }
  }

  private async streamRound(
    context: { systemPrompt?: string; messages: Message[]; tools: Tool[] },
    options: {
      signal?: AbortSignal
      reasoning: ThinkingLevel | undefined
      maxTokens?: number
      observer?: ModelObserver
      round: number
    },
  ): Promise<AssistantMessage> {
    const stream = this.catalog.streamSimple(this.current, context, {
      ...(this.sessionId === undefined ? {} : { sessionId: this.sessionId }),
      signal: options.signal,
      ...(options.reasoning === undefined ? {} : { reasoning: options.reasoning }),
      ...(options.maxTokens === undefined ? {} : { maxTokens: options.maxTokens }),
    })
    for await (const event of stream) {
      switch (event.type) {
        case 'thinking_delta':
          options.observer?.onThinkingDelta?.(event.delta)
          break
        case 'text_delta':
          options.observer?.onTextDelta?.(event.delta)
          break
        case 'toolcall_end':
          options.observer?.onToolCall?.(event.toolCall.name, event.toolCall.arguments)
          break
        case 'start':
        case 'text_start':
        case 'text_end':
        case 'thinking_start':
        case 'thinking_end':
        case 'toolcall_start':
        case 'toolcall_delta':
        case 'done':
        case 'error':
          break
      }
    }
    const final = await stream.result()
    if (final.stopReason === 'aborted') {
      throw options.signal?.reason ?? new Error('The request was aborted.')
    }
    if (final.stopReason === 'error') {
      throw new Error(final.errorMessage || 'The provider returned an error.')
    }
    return final
  }
}

function compatOf(messages: AssistantMessage[]): CompatResponse {
  return {
    id: messages[0]?.responseId ?? uuid(),
    model: messages[0]?.model ?? 'unknown',
    status: 'completed',
    output_text: messages.map(assistantText).join(''),
    output: messages,
    usage: {
      input_tokens: messages.reduce((sum, m) => sum + m.usage.input, 0),
      output_tokens: messages.reduce((sum, m) => sum + m.usage.output, 0),
      total_tokens: messages.reduce((sum, m) => sum + m.usage.totalTokens, 0),
      cost: messages.reduce((sum, m) => sum + m.usage.cost.total, 0),
    },
  }
}

function isAssistant(value: unknown): value is AssistantMessage {
  return Boolean(value) && typeof value === 'object' && (value as { role?: string }).role === 'assistant'
}

function readEffort(params: Record<string, unknown>): ReasoningEffort | undefined {
  const fromReasoning = (params.reasoning as { effort?: unknown } | undefined)?.effort
  const raw = typeof fromReasoning === 'string' ? fromReasoning : params.reasoning_effort
  return typeof raw === 'string' && (REASONING_EFFORTS as readonly string[]).includes(raw)
    ? (raw as ReasoningEffort)
    : undefined
}

function enforceMinimum(effort: ReasoningEffort, minimum: ReasoningEffort): ReasoningEffort {
  return REASONING_EFFORTS.indexOf(effort) < REASONING_EFFORTS.indexOf(minimum) ? minimum : effort
}

/** Accept Fibona/OpenAI-style tool declarations and pi-ai tools alike. */
function normalizeTools(tools: unknown): Tool[] {
  if (!Array.isArray(tools)) return []
  const out: Tool[] = []
  for (const raw of tools) {
    if (!raw || typeof raw !== 'object') continue
    const t = raw as Record<string, unknown>
    if (typeof t.name !== 'string') continue
    out.push({
      name: t.name,
      description: typeof t.description === 'string' ? t.description : '',
      parameters: (t.parameters as Tool['parameters']) ?? { type: 'object', properties: {} },
    })
  }
  return out
}

function runHostTool(call: ToolCall, submit: Submit): string {
  try {
    const args = call.arguments as { code?: unknown; summary?: unknown }
    const code = typeof args.code === 'string' ? args.code : ''
    const summary = typeof args.summary === 'string' ? args.summary : ''
    if (!code.trim()) throw new Error('code must be a non-empty string')
    return JSON.stringify({ scheduled: true, replaced: submit(code, summary) })
  } catch (error) {
    return JSON.stringify({ scheduled: false, error: (error as Error).message ?? String(error) })
  }
}

function errorInfo(error: unknown): { type: string; message: string } {
  const value = error as { name?: string; message?: string } | undefined
  return { type: value?.name ?? typeof error, message: String(value?.message ?? error) }
}
