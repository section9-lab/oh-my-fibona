import { describe, expect, test } from 'bun:test'
import { INSTRUCTIONS } from '@oh-my-fibona/core'
import { TERMINAL, TERMINAL_INSTRUCTIONS } from '../src/terminal.js'

describe('terminal instructions', () => {
  test('append a host block without changing the core instructions', () => {
    expect(TERMINAL_INSTRUCTIONS).toContain(INSTRUCTIONS)
    expect(TERMINAL_INSTRUCTIONS).toBe(`${INSTRUCTIONS}\n\n\n${TERMINAL}`)
  })

  test('describe only the host module loader', () => {
    expect(TERMINAL).toContain('## Terminal host')
    expect(TERMINAL).toContain('require(specifier)')
    expect(TERMINAL).toContain('importModule(specifier)')
  })
})
