import { describe, expect, test } from 'bun:test'
import { createModels } from '@earendil-works/pi-ai'
import { fauxAssistantMessage, fauxProvider, fauxToolCall } from '@earendil-works/pi-ai/providers/faux'
import { Agent, INSTRUCTIONS, Mind, SessionEnv } from '../src/index.js'

function harness(responses: Parameters<ReturnType<typeof fauxProvider>['setResponses']>[0]) {
  const faux = fauxProvider()
  faux.setResponses(responses)
  const models = createModels()
  models.setProvider(faux.provider)
  const model = faux.getModel()
  const mind = new Mind({ models, model, instructions: INSTRUCTIONS, lowestReasoningEffort: 'none' })
  return { faux, models, model, mind }
}

const submit = (code: string, summary: string) =>
  fauxAssistantMessage([fauxToolCall('set_next_cell', { code, summary })])
const say = (text: string) => fauxAssistantMessage(text)

describe('SessionEnv', () => {
  test('persists assignments and globalThis writes, keeps let/const local', async () => {
    const env = new SessionEnv({ stdout: () => {}, stderr: () => {} })
    const first = await env.execute(`counter = 1\nlet hidden = 1\nglobalThis.where = 'here'\nprint('one')`)
    expect(first.error).toBeNull()
    expect(first.output).toBe('one\n')
    const second = await env.execute(`print(typeof hidden)\ncounter += 1\nprint(counter, where)`)
    expect(second.error).toBeNull()
    expect(second.output).toBe('undefined\n2 here\n')
  })

  test('captures console and process.stdout.write', async () => {
    const env = new SessionEnv({ stdout: () => {}, stderr: () => {} })
    const result = await env.execute(`console.log('a')\nconsole.error('b')\nprocess.stdout.write('c')`)
    expect(result.output).toBe('a\nb\nc')
  })

  test('reports a thrown error as text', async () => {
    const env = new SessionEnv({ stdout: () => {}, stderr: () => {} })
    const result = await env.execute(`throw new Error('boom')`)
    expect(result.error).toContain('boom')
    expect(result.quit).toBe(false)
  })
})

describe('Mind + Agent', () => {
  test('runs the next cell the model submits', async () => {
    const { mind } = harness([
      submit(`print('A')\nawait call_me('continue')`, 'print A'),
      say('scheduled A'),
      submit(`print('B')\nquit()`, 'print B'),
      say('scheduled B'),
    ])
    const env = new SessionEnv({ stdout: () => {}, stderr: () => {} })
    const agent = new Agent(mind)

    const cells: string[] = []
    const outputs: string[] = []
    await agent.run(`await call_me('go')`, {
      env,
      onCell: (_number, summary) => cells.push(summary),
      onResult: (_number, result) => outputs.push(result.output),
    })

    expect(cells).toEqual(['Run the bootstrap cell.', 'print A', 'print B'])
    expect(outputs).toEqual(['', 'A\n', 'B\n'])
  })

  test('repairs a failed cell', async () => {
    const { mind } = harness([
      submit(`print('before')\nthrow new Error('broken')`, 'fail'),
      say('scheduled'),
      submit(`print('fixed')\nquit()`, 'recover'),
      say('recovered'),
    ])
    const env = new SessionEnv({ stdout: () => {}, stderr: () => {} })
    const agent = new Agent(mind)
    const summaries: string[] = []
    const errors: string[] = []

    await agent.run(`await call_me('go')`, {
      env,
      onCell: (_n, summary) => summaries.push(summary),
      onResult: (_n, result) => errors.push(result.error ?? ''),
    })

    expect(summaries).toEqual(['Run the bootstrap cell.', 'fail', 'Repair the failed cell.', 'recover'])
    expect(errors[1]).toContain('broken')
  })

  test('a cell that never submits is repaired', async () => {
    const { mind } = harness([
      submit(`print('no submit')`, 'forget'),
      say('scheduled'),
      submit(`print('ok')\nquit()`, 'recover'),
      say('ok'),
    ])
    const env = new SessionEnv({ stdout: () => {}, stderr: () => {} })
    const agent = new Agent(mind)
    const summaries: string[] = []
    const errors: string[] = []
    await agent.run(`await call_me('go')`, {
      env,
      onCell: (_n, summary) => summaries.push(summary),
      onResult: (_n, result) => errors.push(result.error ?? ''),
    })
    expect(summaries).toEqual(['Run the bootstrap cell.', 'forget', 'Repair the failed cell.', 'recover'])
    expect(errors[1]).toContain('without choosing a next cell')
  })

  test('cells use runtime APIs directly, with no built-in tools', async () => {
    const { mind } = harness([
      submit(
        [
          `const { mkdtemp, writeFile, readFile } = await import('node:fs/promises')`,
          `const { tmpdir } = await import('node:os')`,
          `const dir = await mkdtemp(tmpdir() + '/fibona-cell-')`,
          `await writeFile(dir + '/x.txt', 'ok')`,
          `print(await readFile(dir + '/x.txt', 'utf8'))`,
          `quit()`,
        ].join('\n'),
        'node apis',
      ),
      say('done'),
    ])
    const env = new SessionEnv({ stdout: () => {}, stderr: () => {} })
    const agent = new Agent(mind)
    const outputs: string[] = []
    await agent.run(`await call_me('go')`, { env, onResult: (_n, result) => outputs.push(result.output) })
    expect(outputs.at(-1)).toBe('ok\n')
  })
})

describe('stop', () => {
  test('a stopped cell waits for the user instead of repairing', async () => {
    const { mind } = harness([
      submit(`await new Promise((resolve) => setTimeout(resolve, 80))\nawait call_me('wait')`, 'slow'),
      say('scheduled'),
      submit(`print('resumed')\nquit()`, 'resume'),
      say('ok'),
    ])
    const answers: string[] = ['continue']
    const env = new SessionEnv({
      stdout: () => {},
      stderr: () => {},
      readInput: () => answers.shift() ?? '',
    })
    const agent = new Agent(mind)
    const outputs: string[] = []
    const run = agent.run([`globalThis.build_context = () => []`, `await call_me('go')`].join('\n'), {
      env,
      onResult: (_n, result) => outputs.push(result.output),
    })
    setTimeout(() => agent.stop(), 20)
    await run
    expect(outputs).toContain('resumed\n')
    expect(outputs).toContain('ok\n')
  })
})

describe('repair budget', () => {
  test('stops an alternating error/repair loop', async () => {
    const { mind } = harness(
      Array.from({ length: 12 }, (_, index) =>
        index % 2 === 0 ? submit(`print('again')`, `cell ${index}`) : say('ok'),
      ),
    )
    const env = new SessionEnv({ stdout: () => {}, stderr: () => {} })
    const agent = new Agent(mind, { maxRepairs: 2 })
    let message = ''
    try {
      await agent.run(`await call_me('go')`, { env })
    } catch (error) {
      message = String(error)
    }
    expect(message).toContain('repair cells')
  })
})
