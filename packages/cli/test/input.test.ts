import { describe, expect, test } from 'bun:test'
import { asCommand } from '../src/input.js'

describe('asCommand', () => {
  test('accepts ascii commands and trims whitespace', () => {
    expect(asCommand('/model')).toBe('/model')
    expect(asCommand('  /quit  ')).toBe('/quit')
    expect(asCommand('/model openai/gpt-5')).toBe('/model openai/gpt-5')
  })

  test('accepts full-width input from Chinese IMEs', () => {
    expect(asCommand('／quit')).toBe('/quit')
    expect(asCommand('／ｍｏｄｅｌ')).toBe('/model')
    expect(asCommand('　／model')).toBe('/model')
  })

  test('ignores zero-width characters before the slash', () => {
    expect(asCommand('\u200b/help')).toBe('/help')
    expect(asCommand('\ufeff/quit')).toBe('/quit')
  })

  test('leaves tasks alone', () => {
    expect(asCommand('hello')).toBeUndefined()
    expect(asCommand('please run /model later')).toBeUndefined()
    expect(asCommand('')).toBeUndefined()
  })
})

import { CombinedAutocompleteProvider } from '@earendil-works/pi-tui'
import { AtFileAutocomplete } from '../src/ui/completion.js'

describe('completion wrapper', () => {
  test('slash commands keep their leading slash', async () => {
    const combined = new CombinedAutocompleteProvider([{ name: 'quit', description: 'exit' }], '/tmp')
    const provider = new AtFileAutocomplete('/tmp', combined)
    const suggestions = await provider.getSuggestions(['/qui'], 0, 4, {
      signal: new AbortController().signal,
    })
    const item = suggestions?.items[0]
    if (!suggestions || !item) return
    const applied = provider.applyCompletion(['/qui'], 0, 4, item, suggestions.prefix)
    expect(applied.lines[0]).toBe('/quit ')
  })
})
