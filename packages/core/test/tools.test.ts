import { afterEach, describe, expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createTools } from '../src/index.js'

const dirs: string[] = []

function workspace() {
  const dir = mkdtempSync(join(tmpdir(), 'fibona-tools-'))
  dirs.push(dir)
  return createTools({ cwd: dir }) as {
    read: (path: string, opts?: { offset?: number; limit?: number }) => Promise<string>
    write: (path: string, content: string) => Promise<{ path: string; bytes: number }>
    edit: (
      path: string,
      oldText: string,
      newText: string,
      opts?: { replaceAll?: boolean },
    ) => Promise<{ replacements: number }>
    bash: (
      command: string,
      opts?: { timeoutMs?: number },
    ) => Promise<{ stdout: string; stderr: string; exitCode: number | null }>
    ls: (path?: string) => Promise<Array<{ name: string; type: string }>>
  }
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe('tools', () => {
  test('write then read', async () => {
    const tools = workspace()
    await tools.write('nested/file.txt', 'a\nb\nc\n')
    expect(await tools.read('nested/file.txt')).toBe('a\nb\nc\n')
    expect(await tools.read('nested/file.txt', { offset: 2, limit: 1 })).toBe('b')
  })

  test('edit replaces exactly one occurrence', async () => {
    const tools = workspace()
    await tools.write('x.txt', 'one two two')
    const ambiguous = await tools.edit('x.txt', 'two', 'three').catch((error: unknown) => error)
    expect(String(ambiguous)).toContain('occurs 2 times')
    expect((await tools.edit('x.txt', 'one', 'zero')).replacements).toBe(1)
    expect(await tools.read('x.txt')).toBe('zero two two')
    const missing = await tools.edit('x.txt', 'missing', 'x').catch((error: unknown) => error)
    expect(String(missing)).toContain('not found')
  })

  test('bash captures stdout, stderr and exit code', async () => {
    const tools = workspace()
    const result = await tools.bash('echo out; echo err >&2; exit 3')
    expect(result.stdout).toBe('out\n')
    expect(result.stderr).toBe('err\n')
    expect(result.exitCode).toBe(3)
  })

  test('ls marks directories first', async () => {
    const tools = workspace()
    await tools.write('b.txt', 'b')
    await tools.write('a/c.txt', 'c')
    const entries = await tools.ls('.')
    expect(entries[0]?.name).toBe('a')
    expect(entries[0]?.type).toBe('directory')
  })
})
