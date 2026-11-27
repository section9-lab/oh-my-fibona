/**
 * Convert the loose `input` a Fibona cell passes to `call_me` into pi-ai messages.
 *
 * Fibona's Python core accepts the OpenAI Responses API shape (`input` as a string,
 * or a list of messages and output items). Cells mostly pass strings and
 * `build_context()` messages, so this covers those faithfully and converts the
 * Responses-specific items it can (message, function_call_output) while dropping
 * provider-private reasoning items: pi-ai replays thinking blocks from the
 * assistant messages it produced itself.
 */

import type {
  AssistantMessage,
  Message,
  TextContent,
  ToolCall,
  ToolResultMessage,
  UserMessage,
} from '@earendil-works/pi-ai'

const text = (value: string): TextContent => ({ type: 'text', text: value })

/** Stringify only primitives; arbitrary objects become an empty string, not "[object Object]". */
function asText(value: unknown): string {
  if (typeof value === 'string') return value
  if (typeof value === 'number' || typeof value === 'boolean' || typeof value === 'bigint') return String(value)
  return ''
}

function isAssistantMessage(item: Record<string, unknown>): item is AssistantMessage & Record<string, unknown> {
  return (
    typeof item.api === 'string' &&
    typeof item.provider === 'string' &&
    Array.isArray(item.content) &&
    typeof item.usage === 'object' &&
    item.usage !== null
  )
}

function contentText(content: unknown): string {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return asText(content)
  return content
    .map((part) => {
      if (typeof part === 'string') return part
      if (part && typeof part === 'object') {
        const p = part as Record<string, unknown>
        if (typeof p.text === 'string') return p.text
        if (typeof p.content === 'string') return p.content
        if (typeof p.refusal === 'string') return p.refusal
      }
      return ''
    })
    .filter(Boolean)
    .join('\n')
}

function assistantFromCompat(item: Record<string, unknown>): AssistantMessage | undefined {
  const parts: Array<TextContent | ToolCall> = []
  const content = item.content
  if (typeof content === 'string') parts.push(text(content))
  else if (Array.isArray(content)) {
    for (const part of content) {
      if (!part || typeof part !== 'object') continue
      const p = part as Record<string, unknown>
      if (typeof p.text === 'string') parts.push(text(p.text))
      if (p.type === 'toolCall' && typeof p.name === 'string') {
        parts.push({
          type: 'toolCall',
          id: asText(p.id),
          name: p.name,
          arguments: (p.arguments as ToolCall['arguments']) ?? {},
        })
      }
    }
  }
  if (parts.length === 0) return undefined
  // A message produced by pi-ai already carries the provider fields; reuse them.
  if (isAssistantMessage(item)) {
    return { ...item, content: parts }
  }
  return {
    role: 'assistant',
    content: parts,
    api: 'openai-completions',
    provider: 'fibona',
    model: 'unknown',
    usage: {
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 0,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
    stopReason: 'stop',
    timestamp: Date.now(),
  }
}

function breakpoints(content: unknown): Message[] {
  const out: Message[] = []
  if (content === undefined || content === null) return out
  if (typeof content === 'string') return [{ role: 'user', content, timestamp: Date.now() } satisfies UserMessage]
  if (!Array.isArray(content)) return [{ role: 'user', content: asText(content), timestamp: Date.now() }]

  for (const raw of content) {
    if (raw === undefined || raw === null) continue
    if (typeof raw === 'string') {
      out.push({ role: 'user', content: raw, timestamp: Date.now() })
      continue
    }
    if (typeof raw !== 'object') {
      out.push({ role: 'user', content: asText(raw), timestamp: Date.now() })
      continue
    }
    const item = raw as Record<string, unknown>

    // An OpenAI Responses output item: a message to replay.
    if (item.type === 'message') {
      const role = item.role === 'assistant' ? 'assistant' : 'user'
      if (role === 'assistant') {
        const message = assistantFromCompat({ ...item, content: contentText(item.content) })
        if (message) out.push(message)
      } else {
        out.push({ role: 'user', content: contentText(item.content), timestamp: Date.now() })
      }
      continue
    }

    // A tool result from a previous round (Fibona appends these to `input`).
    if (item.type === 'function_call_output') {
      const result: ToolResultMessage = {
        role: 'toolResult',
        toolCallId: asText(item.call_id ?? item.id),
        toolName: asText(item.name) || 'set_next_cell',
        content: [text(asText(item.output))],
        isError: false,
        timestamp: Date.now(),
      }
      out.push(result)
      continue
    }

    // Provider-private replay data; pi-ai keeps thinking blocks on its own messages.
    if (item.type === 'reasoning' || item.type === 'reasoning_summary') continue

    const role = item.role
    if (role === 'system' || role === 'developer') {
      out.push({ role: 'system', content: contentText(item.content), timestamp: Date.now() })
      continue
    }
    if (role === 'assistant') {
      const message = assistantFromCompat(item)
      if (message) out.push(message)
      continue
    }
    if (role === 'toolResult') {
      const result: ToolResultMessage = {
        role: 'toolResult',
        toolCallId: asText(item.toolCallId),
        toolName: asText(item.toolName),
        content: [text(contentText(item.content))],
        isError: Boolean(item.isError),
        timestamp: typeof item.timestamp === 'number' ? item.timestamp : Date.now(),
      }
      out.push(result)
      continue
    }
    // user, and anything unrecognized, reaches the model as text.
    out.push({ role: 'user', content: contentText(item.content), timestamp: Date.now() })
  }
  return out
}

/** Normalize a Fibona `input` argument into pi-ai messages. */
export function toMessages(input: unknown): Message[] {
  return breakpoints(input)
}
