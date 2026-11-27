#!/usr/bin/env node
/**
 * `fibona` — Fibona in your terminal.
 */

import { readFileSync } from 'node:fs'
import { createInterface } from 'node:readline/promises'
import type { Api, Model } from '@earendil-works/pi-ai'
import type { ModelObserver, ReasoningEffort } from '@oh-my-fibona/core'
import { Agent, buildBootstrap, formatError, INSTRUCTIONS, Mind, SessionEnv } from '@oh-my-fibona/core'
import type { FibonaConfig } from './config.js'
import { loadConfig, modelPreference } from './config.js'
import {
  availableModels,
  createCatalog,
  groupByProvider,
  modelLabel,
  PROVIDER_ENV_HINTS,
  pickDefaultModel,
  resolveModelSpec,
} from './models.js'
import { readProjectBootstrap, SessionStore } from './session/store.js'
import { FibonaApp } from './ui/app.js'
import type { PackageManager } from './update.js'
import { runUpdate } from './update.js'

const REASONING_LEVELS: ReasoningEffort[] = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']

function version(): string {
  try {
    const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version?: string }
    return pkg.version ?? '0.0.0'
  } catch {
    return '0.0.0'
  }
}

const HELP = `
fibona — the model writes the next cell of the program it runs.

Usage
  fibona [options] [task...]
  fibona models
  fibona auth
  fibona update [--check] [--manager npm|bun]

Options
  -p, --print              run once, print cell output, no TUI
  -m, --model <spec>       provider/model, or a bare model id
  -r, --reasoning <level>  none|minimal|low|medium|high|xhigh|max
      --lowest <level>     minimum reasoning level (default: none)
      --max-failures <n>   consecutive failed cells before stopping (default: 5)
      --max-repairs <n>    repair cells per run before stopping (default: 5)
      --verbose            show cell code and output in full
      --check              with update: report the latest version, do not install
      --manager <name>     with update: npm or bun (default: detected)
      --force              with update: reinstall even when already current
  -v, --version            print the version
  -h, --help               print this help

Environment
  FIBONA_MODEL             same as --model
  FIBONA_HOME              config directory (default: ~/.fibona)
  FIBONA_LOG_DIR           extra JSONL logs (optional)
  <PROVIDER>_API_KEY       provider keys are read by pi-ai
  ~/.pi/agent/auth.json    reused read-only when present

Examples
  fibona "fix the failing test in src/parser.test.ts"
  fibona -p "summarize README.md into notes.md"
  fibona -m anthropic/claude-sonnet-4-5
  fibona update
`.trim()

interface Options {
  print: boolean
  model?: string
  reasoning?: ReasoningEffort
  lowest?: ReasoningEffort
  maxFailures?: number
  maxRepairs?: number
  verbose: boolean
  task?: string
  command?: 'models' | 'auth' | 'update' | 'help' | 'version'
  check?: boolean
  force?: boolean
  manager?: PackageManager
}

function parseArgs(argv: string[]): Options {
  const options: Options = { print: false, verbose: false }
  const task: string[] = []
  const take = (index: number, flag: string): string => {
    const value = argv[index + 1]
    if (value === undefined || value.startsWith('-')) fail(`${flag} needs a value`)
    return value
  }

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (arg === undefined) continue
    if (arg === '--') {
      task.push(...argv.slice(i + 1))
      break
    }
    if (!arg.startsWith('-')) {
      if (task.length === 0 && (arg === 'models' || arg === 'auth' || arg === 'update')) {
        options.command = arg
        continue
      }
      task.push(arg)
      continue
    }
    const [flag, inline] = arg.includes('=')
      ? [arg.slice(0, arg.indexOf('=')), arg.slice(arg.indexOf('=') + 1)]
      : [arg, undefined]
    const value = (): string => inline ?? take(i++, flag)
    switch (flag) {
      case '-p':
      case '--print':
        options.print = true
        break
      case '-m':
      case '--model':
        options.model = value()
        break
      case '-r':
      case '--reasoning':
        options.reasoning = reasoningValue(value())
        break
      case '--lowest':
        options.lowest = reasoningValue(value())
        break
      case '--max-failures':
        options.maxFailures = Number.parseInt(value(), 10)
        break
      case '--max-repairs':
        options.maxRepairs = Number.parseInt(value(), 10)
        break
      case '--verbose':
        options.verbose = true
        break
      case '--check':
        options.check = true
        break
      case '--force':
        options.force = true
        break
      case '--manager': {
        const manager = value()
        if (manager !== 'npm' && manager !== 'bun') fail('--manager must be npm or bun')
        options.manager = manager
        break
      }
      case '-v':
      case '--version':
        options.command = 'version'
        break
      case '-h':
      case '--help':
        options.command = 'help'
        break
      default:
        fail(`Unknown option ${flag}`)
    }
  }
  if (task.length > 0) options.task = task.join(' ')
  return options
}

function reasoningValue(value: string): ReasoningEffort {
  if (!REASONING_LEVELS.includes(value as ReasoningEffort)) {
    fail(`Unknown reasoning level ${value}. Use ${REASONING_LEVELS.join('|')}.`)
  }
  return value as ReasoningEffort
}

function fail(message: string): never {
  process.stderr.write(`fibona: ${message}\n`)
  process.exit(2)
}

function setupHint(): string {
  const lines = ['No provider credentials found.', '', 'Set an API key and run again, for example:']
  for (const [provider, env] of Object.entries(PROVIDER_ENV_HINTS).slice(0, 8)) {
    lines.push(`  ${env.padEnd(34)} # ${provider}`)
  }
  lines.push(
    '',
    'Already use pi? ~/.pi/agent/auth.json is read automatically.',
    'Or write ~/.fibona/auth.json, same shape as pi:',
    '  {"anthropic": {"type": "api_key", "key": "sk-ant-..."}}',
  )
  return lines.join('\n')
}

function resolve(
  options: Options,
  config: FibonaConfig,
  catalog: ReturnType<typeof createCatalog>,
  available: readonly Model<Api>[],
): { model: Model<Api> } | { error: string } {
  const spec = options.model ?? modelPreference(config)
  if (spec) {
    const model = resolveModelSpec(catalog, spec)
    if (!model) return { error: `Unknown model ${spec}. Try \`fibona models\`.` }
    if (!available.some((candidate) => candidate.provider === model.provider && candidate.id === model.id)) {
      return {
        error:
          `Model ${modelLabel(model)} is known but has no configured auth.\n` +
          `Set ${PROVIDER_ENV_HINTS[model.provider] ?? `${model.provider.toUpperCase()}_API_KEY`}, or add a credential to ~/.fibona/auth.json.`,
      }
    }
    return { model }
  }
  const model = pickDefaultModel(available)
  if (!model) return { error: setupHint() }
  return { model }
}

async function main(): Promise<void> {
  const options = parseArgs(process.argv.slice(2))
  if (options.command === 'help') {
    process.stdout.write(`${HELP}\n`)
    return
  }
  if (options.command === 'version') {
    process.stdout.write(`${version()}\n`)
    return
  }
  if (options.command === 'update') {
    const code = await runUpdate({
      currentVersion: version(),
      check: options.check,
      force: options.force,
      manager: options.manager,
    })
    process.exit(code)
  }

  const config = loadConfig()
  const catalog = createCatalog()
  const available = await availableModels(catalog)

  if (options.command === 'auth') {
    const credentials = await catalog.auth.list()
    const lines = credentials.map((entry) => `${entry.providerId} (${entry.type})`)
    process.stdout.write(lines.length ? `stored credentials:\n${lines.join('\n')}\n` : 'No stored credentials.\n')
    process.stdout.write(
      `\nproviders with auth in this shell: ${available.length === 0 ? 'none' : [...new Set(available.map((model) => model.provider))].join(', ')}\n`,
    )
    if (available.length === 0) process.stdout.write(`\n${setupHint()}\n`)
    return
  }

  if (options.command === 'models') {
    if (available.length === 0) {
      process.stdout.write(`${setupHint()}\n`)
      process.exit(1)
    }
    const preferred = pickDefaultModel(available)
    for (const group of groupByProvider(available)) {
      process.stdout.write(`${group.provider}\n`)
      for (const model of group.models) {
        const mark = preferred && model.provider === preferred.provider && model.id === preferred.id ? '*' : ' '
        process.stdout.write(`  ${mark} ${model.id}${model.name && model.name !== model.id ? `  ${model.name}` : ''}\n`)
      }
    }
    return
  }

  const resolved = resolve(options, config, catalog, available)
  if ('error' in resolved) {
    process.stderr.write(`${resolved.error}\n`)
    process.exit(1)
  }
  const model = resolved.model
  const reasoning = options.reasoning ?? (config.reasoning as ReasoningEffort | undefined) ?? 'medium'
  const lowest = options.lowest ?? (config.lowestReasoning as ReasoningEffort | undefined) ?? 'none'

  if (options.print) {
    await runPrint(options, catalog, model, reasoning, lowest, config)
    return
  }

  const app = new FibonaApp({
    cwd: process.cwd(),
    catalog,
    model,
    available,
    config,
    version: version(),
    reasoning,
    lowestReasoning: lowest,
    verbose: options.verbose || Boolean(config.verbose),
  })

  const shutdown = () => {
    app.dispose('signal')
  }
  process.once('SIGTERM', shutdown)
  process.once('SIGHUP', shutdown)

  await app.start(options.task)
}

async function runPrint(
  options: Options,
  catalog: ReturnType<typeof createCatalog>,
  model: Model<Api>,
  reasoning: ReasoningEffort,
  lowest: ReasoningEffort,
  config: FibonaConfig,
): Promise<void> {
  const cwd = process.cwd()
  const session = SessionStore.open({ cwd, model: modelLabel(model), reasoning, version: version() })
  const rl = createInterface({ input: process.stdin, output: process.stderr })
  const env = new SessionEnv({
    cwd,
    stdout: (text) => process.stdout.write(text),
    stderr: (text) => process.stderr.write(text),
    readInput: (prompt) => rl.question(prompt ? `${prompt}\n` : ''),
  })
  const observer: ModelObserver = {
    onUsage: (usage) => {
      session.append({ type: 'usage', ...usage })
    },
  }
  const mind = new Mind({
    models: catalog.models,
    model,
    instructions: INSTRUCTIONS,
    lowestReasoningEffort: lowest,
    reasoningEffort: reasoning,
    sessionId: session.id,
  })
  const agent = new Agent(mind, {
    maxFailures: options.maxFailures ?? config.maxFailures ?? 5,
    maxRepairs: options.maxRepairs ?? config.maxRepairs ?? 5,
    log: (record) => session.append({ type: 'log', ...record }),
  })

  const task = options.task ?? (process.stdin.isTTY ? await rl.question('task: ') : '')
  if (!task.trim()) {
    process.stderr.write('fibona: no task given\n')
    rl.close()
    process.exit(2)
  }
  session.append({ type: 'task', text: task })
  env.bind({ task })
  if (options.verbose) process.stderr.write(`model ${modelLabel(model)} · reasoning ${reasoning} · ${cwd}\n`)

  try {
    await agent.run(buildBootstrap(readProjectBootstrap(cwd)), {
      env,
      observer,
      onCell: (number, summary) => {
        if (options.verbose) process.stderr.write(`\n--- cell ${number}: ${summary}\n`)
      },
      onResult: (number, result) => {
        session.append({
          type: 'cell_end',
          number,
          status: result.error ? 'error' : 'completed',
          output: result.output,
          error: result.error,
        })
        if (result.error && options.verbose) process.stderr.write(`${result.error}\n`)
      },
    })
    session.close('done')
    rl.close()
  } catch (error) {
    process.stderr.write(`${formatError(error)}\n`)
    session.close('error')
    rl.close()
    process.exitCode = 1
  }
}

main().catch((error) => {
  process.stderr.write(`fibona: ${formatError(error)}\n`)
  process.exit(1)
})
