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
