import { describe, expect, test } from 'bun:test'
import type { SimpleStreamOptions } from '@earendil-works/pi-ai'
import { createModels } from '@earendil-works/pi-ai'
import { fauxAssistantMessage, fauxProvider } from '@earendil-works/pi-ai/providers/faux'
import { INSTRUCTIONS, isFatalModelError, Mind } from '../src/index.js'

function harness(responses: Parameters<ReturnType<typeof fauxProvider>['setResponses']>[0], sessionId?: string) {
  const faux = fauxProvider()
  faux.setResponses(responses)
  const models = createModels()
  models.setProvider(faux.provider)
  const mind = new Mind({
    models,
    model: faux.getModel(),
    instructions: INSTRUCTIONS,
    lowestReasoningEffort: 'none',
    ...(sessionId === undefined ? {} : { sessionId }),
  })
  return { faux, mind }
}

describe('Mind', () => {
  test('sends the session id with every provider request', async () => {
    let seen: SimpleStreamOptions | undefined
    const { mind } = harness(
      [
        (_context, options) => {
          seen = options
          return fauxAssistantMessage('ok')
        },
      ],
      'session-1',
    )

    const response = await mind.query('hi')

    expect(response.output_text).toBe('ok')
    expect(seen?.sessionId).toBe('session-1')
  })

  test('omits the session id when the host has none', async () => {
    let seen: SimpleStreamOptions | undefined
    const { mind } = harness([
      (_context, options) => {
        seen = options
        return fauxAssistantMessage('ok')
      },
    ])

    await mind.query('hi')

    expect(seen && 'sessionId' in seen).toBe(false)
  })
})

describe('isFatalModelError', () => {
  test('treats provider 4xx as unrepairable', () => {
    expect(isFatalModelError('Error: 400: {"type":"MissingSessionID"}\n    at x')).toBe(true)
    expect(isFatalModelError('Error: OpenCode Go error (404): no such model')).toBe(true)
    expect(isFatalModelError('Error: 401: bad key')).toBe(true)
    expect(isFatalModelError('Error: 429: slow down')).toBe(false)
    expect(isFatalModelError('Error: 408: timeout')).toBe(false)
    expect(isFatalModelError('Error: 503: unavailable')).toBe(false)
  })

  test('does not read a status out of a response body', () => {
    expect(isFatalModelError('Error: upstream said {"retry_after": 429}')).toBe(false)
  })

  test('still treats a cell error as repairable', () => {
    expect(isFatalModelError('ReferenceError: foo is not defined\n    at cell 3')).toBe(false)
  })
})
