import { afterEach, describe, expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { SessionEnv } from '@oh-my-fibona/core'
import { bindCellModules, createNodeModuleHost } from '../src/modules.js'

const dirs: string[] = []

function workspace() {
  const dir = mkdtempSync(join(tmpdir(), 'fibona-cli-modules-'))
  dirs.push(dir)
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'fibona-cli-modules-test', private: true }))
  writeFileSync(join(dir, 'local.cjs'), 'module.exports = { value: 42 }\n')
  writeFileSync(join(dir, 'data.json'), '{"value":43}\n')
  writeFileSync(join(dir, 'helper.mjs'), 'export const value = 44\n')

  mkdirSync(join(dir, 'node_modules', 'demo-esm'), { recursive: true })
  writeFileSync(
    join(dir, 'node_modules', 'demo-esm', 'package.json'),
    JSON.stringify({ name: 'demo-esm', version: '1.0.0', type: 'module', main: 'index.mjs' }),
  )
  writeFileSync(join(dir, 'node_modules', 'demo-esm', 'index.mjs'), 'export const value = 45\n')

  // ESM-only: exports has an import condition but no require condition.
  mkdirSync(join(dir, 'node_modules', 'esm-only'), { recursive: true })
  writeFileSync(
    join(dir, 'node_modules', 'esm-only', 'package.json'),
    JSON.stringify({
      name: 'esm-only',
      version: '1.0.0',
      type: 'module',
      exports: { '.': { import: './index.js' } },
    }),
  )
  writeFileSync(join(dir, 'node_modules', 'esm-only', 'index.js'), 'export const value = 46\n')
  return dir
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe('NodeModuleHost', () => {
  test('resolves builtins, CommonJS and JSON from the workspace', () => {
    const dir = workspace()
    const host = createNodeModuleHost({ cwd: dir })

    expect(host.require('node:fs')).toBeDefined()
    expect((host.require('./local.cjs') as { value: number }).value).toBe(42)
    expect((host.require('./data.json') as { value: number }).value).toBe(43)
  })

  test('resolves local ESM, workspace packages and ESM-only packages', async () => {
    const dir = workspace()
    const host = createNodeModuleHost({ cwd: dir })

    expect(((await host.import('./helper.mjs')) as { value: number }).value).toBe(44)
    expect(((await host.import('demo-esm')) as { value: number }).value).toBe(45)
    expect(((await host.import('esm-only')) as { value: number }).value).toBe(46)
    expect(await host.import('node:fs/promises')).toBeDefined()
  })

  test('rejects paths outside the workspace', () => {
    const dir = workspace()
    const host = createNodeModuleHost({ cwd: dir })

    expect(() => host.require('../outside.cjs')).toThrow('escapes the workspace')
    expect(() => host.import('../outside.mjs')).toThrow('escapes the workspace')
  })

  test('names the workspace when a package is missing', () => {
    const dir = workspace()
    const host = createNodeModuleHost({ cwd: dir })

    expect(() => host.require('missing-package')).toThrow(`from workspace ${dir}`)
  })

  test('binds require and importModule into a session', async () => {
    const dir = workspace()
    const host = createNodeModuleHost({ cwd: dir })
    const env = new SessionEnv({ cwd: dir, stdout: () => {}, stderr: () => {} })
    bindCellModules(env, host)

    const result = await env.execute(`
      const local = require('./local.cjs')
      const helper = await importModule('./helper.mjs')
      print(local.value, helper.value)
    `)

    expect(result.error).toBeNull()
    expect(result.output).toBe('42 44\n')
  })
})
