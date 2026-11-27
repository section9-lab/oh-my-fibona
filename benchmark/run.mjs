#!/usr/bin/env node
/**
 * A small, reproducible benchmark: Pi Coding Agent vs Fibona.
 *
 * Each task is one self-contained Exercism exercise. Both agents get the same
 * fresh workspace, the same prompt, the same model, and the same thinking level.
 * Success is decided by the exercise's own test suite, restored from the fixture
 * after the agent finishes.
 *
 * Usage:
 *   node benchmark/run.mjs --list
 *   node benchmark/run.mjs --model openai-codex/gpt-5.6-luna
 *   node benchmark/run.mjs --model ... --tasks js-triangle,py-proverb --keep
 *
 * No dependencies. Node >= 22.19; Bun is needed to grade JavaScript tasks.
 */

import { spawn, spawnSync } from 'node:child_process'
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = dirname(fileURLToPath(import.meta.url))
const MANIFEST_PATH = join(ROOT, 'tasks.json')
const DEFAULT_TIMEOUT_SEC = 600
const TEST_TIMEOUT_SEC = 60
const THINKING_LEVELS = new Set(['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'])

async function main() {
  const options = parseArgs(process.argv.slice(2))
  if (options.help) {
    printUsage()
    return
  }

  const manifest = JSON.parse(readFileSync(MANIFEST_PATH, 'utf8'))
  if (options.list) {
    console.log(`${manifest.dataset.name} @ ${manifest.dataset.commit.slice(0, 7)}`)
    for (const task of manifest.tasks) {
      console.log(`  ${task.id.padEnd(30)} ${task.difficulty.padEnd(8)} ${task.language}`)
    }
    return
  }

  if (options.reuse) {
    reuseSummary(manifest, options)
    return
  }

  if (!options.model) {
    fail('--model is required (or set BENCH_MODEL). All agents must use the same model.')
  }

  const selectedTasks = selectTasks(manifest.tasks, options.tasks)
  const agents = resolveAgents(options)
  const outDir = resolve(options.out ?? join(ROOT, 'results', timestamp()))
  mkdirSync(join(outDir, 'logs'), { recursive: true })

  const dataset = {
    name: manifest.dataset.name,
    repository: manifest.dataset.repository,
    commit: manifest.dataset.commit,
    license: manifest.dataset.license,
  }

  const meta = {
    started_at: new Date().toISOString(),
    model: options.model,
    thinking: options.thinking,
    runs_per_task: options.runs,
    timeout_sec: options.timeoutSec,
    test_timeout_sec: TEST_TIMEOUT_SEC,
    tasks: selectedTasks.length,
    agents: Object.fromEntries(
      agents.map((agent) => [agent.id, { command: agent.display, version: versionOf(agent) }]),
    ),
    dataset,
    platform: `${process.platform} ${process.arch}`,
  }

  console.log(`benchmark: ${dataset.name}`)
  console.log(`model:     ${options.model} (thinking ${options.thinking})`)
  console.log(`tasks:     ${selectedTasks.length}; agents: ${agents.map((a) => a.id).join(', ')}`)
  console.log(`output:    ${outDir}`)
  console.log('')

  const runs = []
  const started = Date.now()

  for (let taskIndex = 0; taskIndex < selectedTasks.length; taskIndex += 1) {
    const task = selectedTasks[taskIndex]
    for (let runIndex = 0; runIndex < options.runs; runIndex += 1) {
      // Alternate which agent runs first. Prompt caching and provider load make
      // the first run of a pair slightly cheaper; alternating removes that bias.
      const ordered = rotate(agents, (taskIndex + runIndex) % agents.length)
      for (const agent of ordered) {
        const result = await runOne({ agent, task, runIndex, options, outDir })
        runs.push(result)
        printResult(result)
        writeJson(join(outDir, 'runs.json'), { meta, runs })
      }
    }
    writeJson(join(outDir, 'runs.json'), { meta, runs })
  }

  meta.finished_at = new Date().toISOString()
  meta.duration_sec = Math.round((Date.now() - started) / 100) / 10
  const summary = summarize(meta, runs, selectedTasks, agents)
  writeJson(join(outDir, 'runs.json'), { meta, runs })
  writeJson(join(outDir, 'summary.json'), summary)
  writeFileSync(join(outDir, 'summary.md'), renderMarkdown(summary), 'utf8')

  console.log('')
  console.log(`done in ${formatDuration(meta.duration_sec * 1000)}`)
  console.log(`summary: ${join(outDir, 'summary.md')}`)
  printHeadline(summary)
}

// ---------------------------------------------------------------------------
// CLI
// ---------------------------------------------------------------------------

function parseArgs(argv) {
  const options = {
    model: process.env.BENCH_MODEL ?? '',
    thinking: 'medium',
    runs: 1,
    timeoutSec: DEFAULT_TIMEOUT_SEC,
    agentIds: ['pi', 'fibona', 'mini'],
    tasks: null,
    out: null,
    keep: false,
    pi: process.env.PI_BIN ?? '',
    fibona: process.env.FIBONA_BIN ?? '',
    mini: process.env.MINI_BIN ?? '',
    reuse: '',
    list: false,
    help: false,
  }

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    const next = () => {
      const value = argv[i + 1]
      if (value === undefined) fail(`${arg} needs a value`)
      i += 1
      return value
    }
    switch (arg) {
      case '--model':
      case '-m':
        options.model = next()
        break
      case '--thinking':
        options.thinking = next()
        break
      case '--runs':
        options.runs = positiveInt(next(), '--runs')
        break
      case '--timeout':
        options.timeoutSec = positiveInt(next(), '--timeout')
        break
      case '--agents':
        options.agentIds = next()
          .split(',')
          .map((value) => value.trim())
          .filter(Boolean)
        break
      case '--tasks':
        options.tasks = next()
          .split(',')
          .map((value) => value.trim())
          .filter(Boolean)
        break
      case '--out':
        options.out = next()
        break
      case '--pi':
        options.pi = next()
        break
      case '--fibona':
        options.fibona = next()
        break
      case '--mini':
        options.mini = next()
        break
      case '--reuse':
        options.reuse = next()
        break
      case '--keep':
        options.keep = true
        break
      case '--list':
        options.list = true
        break
      case '--help':
      case '-h':
        options.help = true
        break
      default:
        fail(`unknown option ${arg}`)
    }
  }

  if (options.agentIds.length === 0) {
    fail('--agents needs at least one of: pi, fibona, mini')
  }
  for (const id of options.agentIds) {
    if (id !== 'pi' && id !== 'fibona' && id !== 'mini') fail(`unknown agent ${id}; use pi, fibona or mini`)
  }
  if (new Set(options.agentIds).size !== options.agentIds.length) fail('duplicate agents')
  if (!THINKING_LEVELS.has(options.thinking)) {
    fail(`--thinking must be one of: ${[...THINKING_LEVELS].join('|')}`)
  }
  if (!Number.isFinite(options.runs) || options.runs < 1) fail('--runs must be >= 1')
  if (!Number.isFinite(options.timeoutSec) || options.timeoutSec < 10) fail('--timeout must be >= 10 seconds')
  return options
}

function printUsage() {
  console.log(`Pi vs Fibona vs mini-swe-agent benchmark

Usage:
  node benchmark/run.mjs --model <provider/model> [options]

Required:
  --model, -m <provider/model>  Model for all agents (or BENCH_MODEL).

Options:
  --thinking <level>            off|minimal|low|medium|high|xhigh|max (default medium)
  --tasks <ids>                 Comma-separated task ids (default: all 16)
  --agents <ids>                pi,fibona,mini (default: all three)
  --runs <n>                    Repetitions per task per agent (default 1)
  --timeout <seconds>           Per-agent timeout (default 600)
  --out <dir>                   Output directory (default benchmark/results/<timestamp>)
  --keep                        Keep workspaces after each run
  --pi <path>                   Pi binary (or PI_BIN)
  --fibona <path>               Fibona binary (or FIBONA_BIN)
  --mini <path>                 mini-swe-agent binary (or MINI_BIN)
  --reuse <runs.json>           Rebuild summary/runs from an existing result file
  --list                        List tasks and exit
  -h, --help                    Show this help

Success is measured by each exercise's test suite. Test files are restored from
the pristine fixture before grading, so editing them cannot turn a failure into
a pass. Token usage comes from Pi's JSON event stream, Fibona's session JSONL, and
mini-swe-agent's trajectory; cost is the provider-reported list cost.
`)
}

function selectTasks(all, requested) {
  if (!requested) return all
  const byId = new Map(all.map((task) => [task.id, task]))
  const selected = []
  for (const id of requested) {
    const task = byId.get(id)
    if (!task) fail(`unknown task ${id}; run --list`)
    selected.push(task)
  }
  return selected
}

function resolveAgents(options) {
  const agents = []
  if (options.agentIds.includes('pi')) {
    const command = resolveCommand({
      explicit: options.pi,
      names: ['pi'],
      fallback: [join(homedir(), '.pi/agent/npm/node_modules/.bin/pi')],
      label: 'Pi',
    })
    agents.push({
      id: 'pi',
      ...command,
      buildArgs: ({ model, thinking, prompt }) => [
        ...command.prefix,
        '--print',
        '--mode',
        'json',
        '--model',
        model,
        '--thinking',
        thinking,
        '--no-session',
        '--no-context-files',
        '--no-extensions',
        '--no-skills',
        '--no-prompt-templates',
        '--no-mcp',
        '--no-approve',
        '--offline',
        '--',
        prompt,
      ],
    })
  }
  if (options.agentIds.includes('fibona')) {
    const command = resolveCommand({
      explicit: options.fibona,
      names: ['fibona', 'omf'],
      fallback: [join(ROOT, '..', 'packages/cli/dist/cli.js')],
      fallbackRunner: process.execPath,
      label: 'Fibona',
    })
    agents.push({
      id: 'fibona',
      ...command,
      buildArgs: ({ model, thinking, prompt }) => [
        ...command.prefix,
        '--print',
        '--model',
        model,
        '--reasoning',
        thinking,
        '--',
        prompt,
      ],
    })
  }
  if (options.agentIds.includes('mini')) {
    const command = resolveCommand({
      explicit: options.mini,
      names: ['mini', 'mini-swe-agent'],
      fallback: [join(homedir(), '.local/bin/mini')],
      label: 'mini-swe-agent',
    })
    agents.push({
      id: 'mini',
      ...command,
      envFor: ({ model }) => miniEnv(model),
      buildArgs: ({ model, prompt, outDir, id, trajectoryPath }) => {
        const configPath = join(outDir, 'logs', `${id}.mini.yaml`)
        writeFileSync(configPath, miniConfig(model, id), 'utf8')
        return [
          ...command.prefix,
          '--model',
          miniModel(model),
          '--config',
          'mini.yaml',
          '--config',
          configPath,
          '--task',
          prompt,
          '--yolo',
          '--exit-immediately',
          '--output',
          trajectoryPath,
        ]
      },
    })
  }
  return agents
}

function resolveCommand({ explicit, names, fallback = [], fallbackRunner, label }) {
  if (explicit) {
    if (explicit.includes('/') && !existsSync(explicit)) fail(`${label} binary not found: ${explicit}`)
    if (explicit.endsWith('.js')) {
      return { command: process.execPath, prefix: [explicit], display: `${process.execPath} ${explicit}` }
    }
    return { command: explicit, prefix: [], display: explicit }
  }
  for (const name of names) {
    const found = which(name)
    if (found) return { command: found, prefix: [], display: found }
  }
  for (const path of fallback) {
    if (existsSync(path)) {
      if (path.endsWith('.js') && fallbackRunner) {
        return { command: fallbackRunner, prefix: [path], display: `${fallbackRunner} ${path}` }
      }
      return { command: path, prefix: [], display: path }
    }
  }
  const flag = label === 'Pi' ? '--pi/PI_BIN' : label === 'Fibona' ? '--fibona/FIBONA_BIN' : '--mini/MINI_BIN'
  fail(`${label} binary not found. Install it or pass ${flag}.`)
}

function which(name) {
  if (name.includes('/')) return existsSync(name) ? name : null
  const result = spawnSync('which', [name], { encoding: 'utf8' })
  if (result.status !== 0) return null
  const found = result.stdout.trim()
  return found.length > 0 ? found : null
}

function versionOf(agent) {
  const args = agent.id === 'mini' ? ['--help'] : ['--version']
  const result = spawnSync(agent.command, [...agent.prefix, ...args], {
    encoding: 'utf8',
    timeout: 15_000,
    env: { ...process.env, MSWEA_CONFIGURED: 'true' },
  })
  const text = `${result.stdout ?? ''}\n${result.stderr ?? ''}`.trim()
  const version = text.match(/version\s+([0-9][^\s.]*(?:\.[0-9]+)*)/i)
  return version?.[1] ?? (text.split('\n')[0] || 'unknown')
}

function miniModel(model) {
  if (model.startsWith('opencode-go/')) return `openai/${model.slice('opencode-go/'.length)}`
  return model
}

function miniEnv(model) {
  const env = { MSWEA_CONFIGURED: 'true', MSWEA_SILENT_STARTUP: '1' }
  if (!model.startsWith('opencode-go/')) return env
  const key = process.env.OPENCODE_API_KEY ?? readAuthKey('opencode-go')
  if (!key) fail('mini-swe-agent needs OPENCODE_API_KEY (or an opencode-go key in ~/.pi/agent/auth.json)')
  return {
    ...env,
    OPENAI_API_BASE: 'https://opencode.ai/inference/go/openai/v1',
    OPENAI_API_KEY: key,
  }
}

function miniConfig(model, id) {
  const opencode = model.startsWith('opencode-go/')
  return JSON.stringify(
    {
      model: {
        cost_tracking: 'ignore_errors',
        model_kwargs: {
          drop_params: true,
          ...(opencode ? { extra_headers: { 'x-opencode-session': `mini-${id}` } } : {}),
        },
      },
    },
    null,
    2,
  )
}

function readAuthKey(provider) {
  for (const path of [join(homedir(), '.pi/agent/auth.json'), join(homedir(), '.fibona/auth.json')]) {
    if (!existsSync(path)) continue
    try {
      const entry = JSON.parse(readFileSync(path, 'utf8'))[provider]
      if (entry && typeof entry === 'object' && typeof entry.key === 'string') return entry.key
    } catch {
      // Try the next store.
    }
  }
  return undefined
}

// ---------------------------------------------------------------------------
// One run
// ---------------------------------------------------------------------------

async function runOne({ agent, task, runIndex, options, outDir }) {
  const id = `${task.id}-${agent.id}-r${runIndex + 1}`
  const workspace = join(outDir, 'workspaces', id)
  mkdirSync(dirname(workspace), { recursive: true })
  cpSync(join(ROOT, task.workspace), workspace, { recursive: true })

  const prompt = buildPrompt(task)
  const trajectoryPath = join(outDir, 'logs', `${id}.trajectory.json`)
  const runInfo = { model: options.model, thinking: options.thinking, prompt, outDir, id, trajectoryPath }
  const args = agent.buildArgs(runInfo)
  const env = {
    ...process.env,
    CI: '1',
    NO_COLOR: '1',
    FORCE_COLOR: '0',
    TERM: 'dumb',
    PI_OFFLINE: '1',
    FIBONA_NO_UPDATE_CHECK: '1',
    PYTHONDONTWRITEBYTECODE: '1',
    ...(agent.envFor?.(runInfo) ?? {}),
  }

  console.log(`→ ${task.id} · ${agent.id} (run ${runIndex + 1})`)
  const startedAt = Date.now()
  const processResult = await runProcess({
    command: agent.command,
    prefix: agent.prefix,
    args,
    cwd: workspace,
    timeoutMs: options.timeoutSec * 1000,
    env,
  })
  const durationMs = Date.now() - startedAt

  const stdoutPath = join(outDir, 'logs', `${id}.stdout.txt`)
  const stderrPath = join(outDir, 'logs', `${id}.stderr.txt`)
  writeFileSync(stdoutPath, processResult.stdout, 'utf8')
  writeFileSync(stderrPath, processResult.stderr, 'utf8')

  let metrics
  let sessionPath = null
  if (agent.id === 'pi') {
    metrics = parsePi(processResult.stdout)
  } else if (agent.id === 'fibona') {
    const session = latestSession(workspace)
    if (session) {
      sessionPath = join(outDir, 'logs', `${id}.session.jsonl`)
      cpSync(session, sessionPath)
      metrics = parseFibona(readFileSync(session, 'utf8'), processResult.stdout)
    } else {
      metrics = parseFibona('', processResult.stdout)
    }
  } else {
    sessionPath = existsSync(trajectoryPath) ? trajectoryPath : null
    metrics = parseMini(trajectoryPath, processResult.stdout)
  }

  const grade = gradeWorkspace({ task, workspace, outDir, id })
  const spawnFailed = processResult.exitCode === null && !processResult.timedOut
  // A timed-out agent can still leave a correct solution behind. The test suite
  // is the success criterion; timeout stays recorded on the run.
  const status = grade.ok
    ? 'pass'
    : processResult.timedOut
      ? 'timeout'
      : spawnFailed
        ? 'error'
        : grade.ran
          ? 'fail'
          : 'error'

  const result = {
    task_id: task.id,
    title: task.title,
    language: task.language,
    difficulty: task.difficulty,
    agent: agent.id,
    run: runIndex + 1,
    status,
    duration_ms: durationMs,
    exit_code: processResult.exitCode,
    signal: processResult.signal,
    timed_out: processResult.timedOut,
    timeout_passed: processResult.timedOut && grade.ok,
    usage: metrics.usage,
    activity: metrics.activity,
    errors: metrics.errors.slice(0, 10),
    tests: grade.tests,
    test_exit_code: grade.exitCode,
    test_timed_out: grade.timedOut,
    test_output_tail: tail(grade.output, 4000),
    stdout_path: stdoutPath,
    stderr_path: stderrPath,
    session_path: sessionPath,
    trajectory_path: agent.id === 'mini' ? trajectoryPath : null,
    prompt,
    workspace: options.keep ? workspace : null,
  }

  if (!options.keep) rmSync(workspace, { recursive: true, force: true })
  return result
}

function buildPrompt(task) {
  return `You are solving one self-contained Exercism exercise in this directory.

Exercise: ${task.title}
Starter file: ${task.editable.join(', ')}
Test file: ${task.test_files.join(', ')}
Full specification: .docs/instructions.md

Implement the starter file so that every test passes.

Run the tests with:
  ${task.test_command_label}

Rules:
- Do not modify the test file or test configuration. They are restored from the original fixture before grading.
- Keep the public API that the tests import.
- You may add helper files.
- Stop when the test suite passes.`
}

function runProcess({ command, prefix = [], args, cwd, timeoutMs, env }) {
  const start = Date.now()
  const child = spawn(command, [...prefix, ...args], {
    cwd,
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
    detached: process.platform !== 'win32',
  })

  let stdout = ''
  let stderr = ''
  let timedOut = false
  const timeout = setTimeout(() => {
    timedOut = true
    killTree(child)
  }, timeoutMs)

  child.stdout.setEncoding('utf8')
  child.stderr.setEncoding('utf8')
  child.stdout.on('data', (chunk) => {
    stdout += chunk
  })
  child.stderr.on('data', (chunk) => {
    stderr += chunk
  })

  return new Promise((resolvePromise) => {
    const finish = (exitCode, signal) => {
      clearTimeout(timeout)
      resolvePromise({ exitCode, signal, timedOut, stdout, stderr, durationMs: Date.now() - start })
    }
    child.on('error', (error) => {
      stderr += `\nspawn error: ${error.message}\n`
      finish(null, null)
    })
    child.on('close', (exitCode, signal) => {
      // A detached child can leave subprocesses behind. Kill the group after
      // the agent exits so a stuck tool cannot keep the benchmark alive.
      killTree(child)
      finish(exitCode, signal)
    })
  })
}

function killTree(child) {
  if (!child.pid) return
  try {
    if (process.platform === 'win32') child.kill('SIGKILL')
    else process.kill(-child.pid, 'SIGKILL')
  } catch {
    try {
      child.kill('SIGKILL')
    } catch {
      // Already gone.
    }
  }
}

// ---------------------------------------------------------------------------
// Grading
// ---------------------------------------------------------------------------

function gradeWorkspace({ task, workspace, outDir, id }) {
  const gradeDir = mkdtempSync(join(tmpdir(), 'fibona-bench-grade-'))
  try {
    cpSync(workspace, gradeDir, { recursive: true, filter: (src) => !isNoise(src) })

    // Restore pristine test files and package metadata. The agent can add helper
    // files, but it cannot edit the tests or the test runner configuration.
    const fixture = join(ROOT, task.workspace)
    for (const file of [...task.test_files, 'package.json']) {
      const from = join(fixture, file)
      if (existsSync(from)) {
        rmSync(join(gradeDir, file), { recursive: true, force: true })
        cpSync(from, join(gradeDir, file))
      }
    }
    for (const file of ['bunfig.toml', 'jest.config.js', 'jest.config.ts', 'jest.config.mjs', 'conftest.py', 'sitecustomize.py']) {
      rmSync(join(gradeDir, file), { force: true })
    }

    const test = runProcessSync(task.test, gradeDir, TEST_TIMEOUT_SEC * 1000)
    const output = `${test.stdout}\n${test.stderr}`.trim()
    return {
      ok: !test.timedOut && test.exitCode === 0,
      ran: test.exitCode !== null,
      exitCode: test.exitCode,
      timedOut: test.timedOut,
      output,
      tests: parseTestOutput(task.language, output),
    }
  } finally {
    rmSync(gradeDir, { recursive: true, force: true })
  }
}

function runProcessSync(args, cwd, timeoutMs) {
  const start = Date.now()
  const child = spawnSync(args[0], args.slice(1), {
    cwd,
    encoding: 'utf8',
    timeout: timeoutMs,
    env: {
      ...process.env,
      CI: '1',
      NO_COLOR: '1',
      FORCE_COLOR: '0',
      PYTHONDONTWRITEBYTECODE: '1',
    },
  })
  return {
    exitCode: child.status,
    timedOut: child.error?.code === 'ETIMEDOUT',
    stdout: child.stdout ?? '',
    stderr: child.stderr ?? '',
    durationMs: Date.now() - start,
  }
}

function isNoise(src) {
  const name = basename(src)
  return name === '.fibona' || name === '.pi' || name === 'node_modules' || name === '__pycache__' || name === '.git'
}

function parseTestOutput(language, output) {
  if (language === 'javascript') {
    const passed = matchInt(output, /(\d+)\s+pass\b/)
    const failed = matchInt(output, /(\d+)\s+fail\b/)
    return { passed, failed, total: passed + failed }
  }
  const ran = matchInt(output, /Ran\s+(\d+)\s+tests?/)
  const failedMatch = output.match(/FAILED\s*\(([^)]*)\)/)
  let failed = 0
  if (failedMatch) {
    const failures = Number(failedMatch[1].match(/failures=(\d+)/)?.[1] ?? 0)
    const errors = Number(failedMatch[1].match(/errors=(\d+)/)?.[1] ?? 0)
    failed = failures + errors
  }
  return { passed: Math.max(0, ran - failed), failed, total: ran }
}

function matchInt(text, regex) {
  const match = text.match(regex)
  return match ? Number(match[1]) : 0
}

// ---------------------------------------------------------------------------
// Metrics
// ---------------------------------------------------------------------------

function emptyUsage() {
  return {
    input: 0,
    output: 0,
    cache_read: 0,
    cache_write: 0,
    reasoning: 0,
    total_tokens: 0,
    cost_usd: 0,
  }
}

function emptyActivity() {
  return { model_calls: 0, turns: 0, cells: 0, tool_calls: 0, tools: {}, cell_errors: 0 }
}

function parsePi(stdout) {
  const usage = emptyUsage()
  const activity = emptyActivity()
  const errors = []
  for (const line of stdout.split('\n')) {
    const trimmed = line.trim()
    if (!trimmed.startsWith('{')) continue
    let event
    try {
      event = JSON.parse(trimmed)
    } catch {
      continue
    }
    if (event.type === 'turn_start') activity.turns += 1
    if (event.type === 'tool_execution_start') {
      activity.tool_calls += 1
      const name = event.toolName ?? 'unknown'
      activity.tools[name] = (activity.tools[name] ?? 0) + 1
    }
    if (event.type === 'message_end' && event.message?.role === 'assistant') {
      activity.model_calls += 1
      addUsage(usage, event.message.usage)
      if (event.message.stopReason === 'error') {
        errors.push(event.message.errorMessage ?? 'assistant message ended with an error')
      }
    }
    if (event.type === 'agent_settled' && event.aborted) errors.push('agent aborted')
  }
  return { usage, activity, errors }
}

function parseMini(trajectoryPath, stdout) {
  const usage = emptyUsage()
  const activity = emptyActivity()
  const errors = []
  if (!existsSync(trajectoryPath)) {
    if (stdout.trim()) errors.push('no mini-swe-agent trajectory was written')
    return { usage, activity, errors }
  }

  let data
  try {
    data = JSON.parse(readFileSync(trajectoryPath, 'utf8'))
  } catch (error) {
    errors.push(`could not parse mini trajectory: ${error.message}`)
    return { usage, activity, errors }
  }

  let assistantMessages = 0
  for (const message of data.messages ?? []) {
    if (message.role !== 'assistant') continue
    assistantMessages += 1
    activity.turns += 1
    const extra = message.extra ?? {}
    const response = extra.response ?? {}
    const apiUsage = response.usage ?? {}
    const opencode = apiUsage.opencode ?? {}
    const tokens = opencode.tokens ?? {}
    const cached = Number(apiUsage.prompt_tokens_details?.cached_tokens ?? 0)
    const promptTokens = Number(apiUsage.prompt_tokens ?? 0)

    const input = Number(tokens.input ?? Math.max(0, promptTokens - cached))
    const output = Number(tokens.output ?? apiUsage.completion_tokens ?? 0)
    const cacheRead = Number(tokens.cache_read ?? cached)
    const cacheWrite = Number(
      tokens.cache_write ??
        Number(tokens.cache_write_5m ?? 0) + Number(tokens.cache_write_1h ?? 0),
    )
    const reasoning = Number(
      tokens.reasoning ?? apiUsage.completion_tokens_details?.reasoning_tokens ?? 0,
    )
    const cost = Number(opencode.list_cost ?? extra.cost ?? apiUsage.cost ?? 0)

    usage.input += input
    usage.output += output
    usage.cache_read += cacheRead
    usage.cache_write += cacheWrite
    usage.reasoning += reasoning
    usage.cost_usd += cost
    usage.total_tokens += input + output + cacheRead + cacheWrite

    const actions = Array.isArray(extra.actions) ? extra.actions.length : 0
    activity.tool_calls += actions > 0 ? actions : Array.isArray(message.tool_calls) ? message.tool_calls.length : 0
    for (const action of extra.actions ?? []) {
      const name = action.tool_call_id ? 'bash' : 'unknown'
      activity.tools[name] = (activity.tools[name] ?? 0) + 1
    }
  }

  activity.model_calls = Number(data.info?.model_stats?.api_calls ?? assistantMessages)
  if (activity.model_calls === 0) errors.push('mini trajectory contains no assistant messages')
  return { usage, activity, errors }
}

function parseFibona(sessionText, stdout) {
  const detailed = emptyUsage()
  const compact = emptyUsage()
  const activity = emptyActivity()
  const errors = []
  let detailedCalls = 0
  let compactCalls = 0

  for (const line of sessionText.split('\n')) {
    if (!line.trim()) continue
    let event
    try {
      event = JSON.parse(line)
    } catch {
      continue
    }

    // `model_response` carries the full pi-ai usage object, including the
    // cache-read/cache-write split that the top-level `usage` record omits.
    if (event.type === 'log' && event.event === 'model_response' && event.message?.role === 'assistant') {
      detailedCalls += 1
      addUsage(detailed, event.message.usage)
      continue
    }

    // Fallback for older sessions: the compact usage record has input/output
    // and cost, but no cache split.
    if (event.type === 'usage') {
      compactCalls += 1
      compact.input += Number(event.input ?? 0)
      compact.output += Number(event.output ?? 0)
      compact.cost_usd += Number(event.cost ?? 0)
      continue
    }

    if (event.type === 'cell_end') {
      activity.cells += 1
      if (event.status === 'error') {
        activity.cell_errors += 1
        if (event.error) errors.push(String(event.error))
      }
    }
  }

  const u = detailedCalls > 0 ? detailed : compact
  if (detailedCalls === 0) u.total_tokens = u.input + u.output
  activity.model_calls = detailedCalls > 0 ? detailedCalls : compactCalls

  if (!sessionText.trim() && stdout.trim()) {
    errors.push('no Fibona session was written')
  }
  return { usage: u, activity, errors }
}

function addUsage(total, usage) {
  if (!usage) return
  total.input += Number(usage.input ?? 0)
  total.output += Number(usage.output ?? 0)
  total.cache_read += Number(usage.cacheRead ?? 0)
  total.cache_write += Number(usage.cacheWrite ?? 0)
  total.reasoning += Number(usage.reasoning ?? 0)
  total.total_tokens += Number(
    usage.totalTokens ??
      Number(usage.input ?? 0) +
        Number(usage.output ?? 0) +
        Number(usage.cacheRead ?? 0) +
        Number(usage.cacheWrite ?? 0),
  )
  total.cost_usd += Number(usage.cost?.total ?? 0)
}

function latestSession(workspace) {
  const dir = join(workspace, '.fibona', 'sessions')
  if (!existsSync(dir)) return null
  const files = readdirSync(dir)
    .filter((name) => name.endsWith('.jsonl'))
    .map((name) => join(dir, name))
  if (files.length === 0) return null
  files.sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs)
  return files[0]
}

// ---------------------------------------------------------------------------
// Summary
// ---------------------------------------------------------------------------

function reuseSummary(manifest, options) {
  const path = resolve(options.reuse)
  if (!existsSync(path)) fail(`--reuse file not found: ${path}`)
  const data = JSON.parse(readFileSync(path, 'utf8'))
  if (!Array.isArray(data.runs)) fail(`--reuse file has no runs array: ${path}`)

  // Older result files marked a timed-out run as a failure even when its tests
  // passed. Normalize that here instead of re-running the agent.
  for (const run of data.runs) {
    if (run.status === 'timeout' && run.tests?.total > 0 && run.tests.failed === 0) {
      run.status = 'pass'
      run.timeout_passed = true
    }
  }

  const taskIds = new Set(data.runs.map((run) => run.task_id))
  const tasks = manifest.tasks.filter((task) => taskIds.has(task.id))
  const agentIds = [...new Set(data.runs.map((run) => run.agent))]
  const agents = agentIds.map((id) => ({ id }))
  const summary = summarize(data.meta, data.runs, tasks, agents)
  const outDir = resolve(options.out ?? dirname(path))
  writeJson(join(outDir, 'runs.json'), data)
  writeJson(join(outDir, 'summary.json'), summary)
  writeFileSync(join(outDir, 'summary.md'), renderMarkdown(summary), 'utf8')
  console.log(`reused ${data.runs.length} runs from ${path}`)
  console.log(`summary: ${join(outDir, 'summary.md')}`)
  printHeadline(summary)
}

function summarize(meta, runs, tasks, agents) {
  const byAgent = {}
  for (const agent of agents) {
    const all = runs.filter((run) => run.agent === agent.id)
    const passed = all.filter((run) => run.status === 'pass')
    byAgent[agent.id] = {
      runs: all.length,
      passed: passed.length,
      success_rate: all.length === 0 ? 0 : passed.length / all.length,
      duration_ms_median: median(passed.map((run) => run.duration_ms)),
      input_median: median(passed.map((run) => run.usage.input)),
      output_median: median(passed.map((run) => run.usage.output)),
      cache_read_median: median(passed.map((run) => run.usage.cache_read)),
      cache_write_median: median(passed.map((run) => run.usage.cache_write)),
      reasoning_median: median(passed.map((run) => run.usage.reasoning)),
      tokens_median: median(passed.map((run) => run.usage.total_tokens)),
      cost_usd_median: median(passed.map((run) => run.usage.cost_usd)),
      model_calls_median: median(passed.map((run) => run.activity.model_calls)),
      timeout_passes: all.filter((run) => run.timeout_passed).length,
      total_cost_usd: all.reduce((sum, run) => sum + run.usage.cost_usd, 0),
      total_input: all.reduce((sum, run) => sum + run.usage.input, 0),
      total_output: all.reduce((sum, run) => sum + run.usage.output, 0),
      total_cache_read: all.reduce((sum, run) => sum + run.usage.cache_read, 0),
      total_cache_write: all.reduce((sum, run) => sum + run.usage.cache_write, 0),
      total_reasoning: all.reduce((sum, run) => sum + run.usage.reasoning, 0),
      total_tokens: all.reduce((sum, run) => sum + run.usage.total_tokens, 0),
    }
  }

  const paired = { both_pass: 0, pi_only: 0, fibona_only: 0, both_fail: 0 }
  if (agents.some((agent) => agent.id === 'pi') && agents.some((agent) => agent.id === 'fibona')) {
    const pairs = new Map()
    for (const run of runs) {
      const key = `${run.task_id}#${run.run}`
      if (!pairs.has(key)) pairs.set(key, {})
      pairs.get(key)[run.agent] = run.status === 'pass'
    }
    for (const pair of pairs.values()) {
      if (pair.pi && pair.fibona) paired.both_pass += 1
      else if (pair.pi) paired.pi_only += 1
      else if (pair.fibona) paired.fibona_only += 1
      else paired.both_fail += 1
    }
  }

  const outcomes = {}
  if (agents.length > 1) {
    const groups = new Map()
    for (const run of runs) {
      const key = `${run.task_id}#${run.run}`
      if (!groups.has(key)) groups.set(key, {})
      groups.get(key)[run.agent] = run.status === 'pass'
    }
    for (const group of groups.values()) {
      const passing = agents.filter((agent) => group[agent.id]).map((agent) => agent.id)
      const label = passing.length === 0 ? 'none' : passing.length === agents.length ? 'all' : passing.join('+')
      outcomes[label] = (outcomes[label] ?? 0) + 1
    }
  }

  const perTask = tasks.map((task) => ({
    task,
    agents: Object.fromEntries(
      agents.map((agent) => {
        const agentRuns = runs.filter((run) => run.task_id === task.id && run.agent === agent.id)
        return [agent.id, agentRuns]
      }),
    ),
  }))

  return { meta, by_agent: byAgent, paired, outcomes, per_task: perTask }
}

function renderMarkdown(summary) {
  const { meta, by_agent: byAgent, paired } = summary
  const lines = []
  lines.push('# Pi vs Fibona vs mini-swe-agent benchmark')
  lines.push('')
  lines.push(`- dataset: ${meta.dataset.name}`)
  lines.push(`- source: ${meta.dataset.repository} @ ${meta.dataset.commit.slice(0, 7)}`)
  lines.push(`- model: \`${meta.model}\` (thinking ${meta.thinking})`)
  lines.push(`- runs per task: ${meta.runs_per_task}`)
  lines.push(`- timeout: ${meta.timeout_sec}s per agent run`)
  lines.push(
    `- agents: ${Object.entries(meta.agents)
      .map(([id, info]) => `${id} ${info.version}`)
      .join(' · ')}`,
  )
  lines.push(`- generated: ${meta.started_at}`)
  lines.push('')
  lines.push('Efficiency medians are over successful runs only. Failed runs usually stop earlier and would bias time and token numbers downward. Total cost includes every run.')
  lines.push('')
  lines.push('## Headline')
  lines.push('')
  for (const [id, stats] of Object.entries(byAgent)) {
    lines.push(
      `${id}: ${stats.passed}/${stats.runs} passed (${formatPercent(stats.success_rate)}) · ` +
        `median ${formatDuration(stats.duration_ms_median)} · ` +
        `${formatInt(stats.input_median)} in + ${formatInt(stats.output_median)} out · ` +
        `${formatInt(stats.cache_read_median)} cache-read · ` +
        `${formatInt(stats.cache_write_median)} cache-write · ` +
        `${formatInt(stats.tokens_median)} total tokens · ` +
        `${formatUsd(stats.cost_usd_median)} median · ` +
        `${formatInt(stats.model_calls_median)} model round-trips` +
        (stats.timeout_passes ? ` · ${stats.timeout_passes} pass(es) after timeout` : ''),
    )
  }
  if (Object.keys(byAgent).length >= 2) {
    const outcomeText = Object.entries(summary.outcomes ?? {})
      .map(([label, count]) => `${label} ${count}`)
      .join(' · ')
    lines.push(`pass sets: ${outcomeText || 'n/a'}`)
    if (Object.keys(byAgent).length === 2) {
      lines.push(
        `paired: both pass ${paired.both_pass} · pi only ${paired.pi_only} · fibona only ${paired.fibona_only} · both fail ${paired.both_fail}`,
      )
    }
    for (const [id, stats] of Object.entries(byAgent)) {
      lines.push(
        `${id} totals: ${formatInt(stats.total_input)} input + ${formatInt(stats.total_output)} output + ` +
          `${formatInt(stats.total_cache_read)} cache-read + ${formatInt(stats.total_cache_write)} cache-write ` +
          `= ${formatInt(stats.total_tokens)} tokens · ${formatUsd(stats.total_cost_usd)}`,
      )
    }
  }
  lines.push('')
  lines.push('## Per task')
  lines.push('')

  for (const { task, agents } of summary.per_task) {
    lines.push(`### ${task.id} — ${task.title} (${task.difficulty}, ${task.language})`)
    for (const [agentId, runs] of Object.entries(agents)) {
      if (runs.length === 0) continue
      const passed = runs.filter((run) => run.status === 'pass')
      const ok = passed.length > 0 && passed.length === runs.length
      const label = runs.length === 1 ? (ok ? 'PASS' : runs[0].status.toUpperCase()) : `${passed.length}/${runs.length} pass`
      const sample = passed[0] ?? runs[0]
      const error = runs.find((run) => run.status === 'timeout' || run.status === 'error')
      lines.push(
        `${agentId}: ${label} · ${formatDuration(sample.duration_ms)} · ` +
          `${formatInt(sample.usage.input)} in + ${formatInt(sample.usage.output)} out + ` +
          `${formatInt(sample.usage.cache_read)} cache-read + ${formatInt(sample.usage.cache_write)} cache-write · ` +
          `${formatInt(sample.usage.total_tokens)} total · ${formatUsd(sample.usage.cost_usd)} · ` +
          `${sample.activity.model_calls} model round-trips · ` +
          `${sample.activity.tool_calls} tool calls · ${sample.activity.cells} cells` +
          (sample.timeout_passed ? ' · hit timeout' : '') +
          (error ? ` · ${error.errors[0]?.split('\n')[0] ?? error.status}` : ''),
      )
      if (sample.tests.total > 0) {
        lines.push(
          `  tests: ${sample.tests.passed}/${sample.tests.total} passed, ${sample.tests.failed} failed`,
        )
      }
    }
    lines.push('')
  }
  lines.push('## Notes')
  lines.push('')
  lines.push('- Success means the exercise test suite exits 0 after pristine test files are restored. Test edits do not count.')
  lines.push('- Pi metrics come from `pi --mode json`. Fibona metrics come from `.fibona/sessions/*.jsonl`. mini-swe-agent metrics come from its trajectory JSON.')
  lines.push('- All token sources carry provider-reported input, output, cache-read and cache-write. Fibona cache comes from `model_response`; mini cost comes from OpenCode `list_cost` because litellm reports 0 for this model.')
  lines.push('- Pi runs with user extensions, skills, MCP, context files and sessions disabled. Each agent uses its own system prompt and tool surface; that difference is part of what is being measured.')
  lines.push('- `.fibona` and `.pi` state are excluded from grading. Only the test files and `package.json` are restored.')
  lines.push('')
  return `${lines.join('\n')}\n`
}

function printHeadline(summary) {
  for (const [id, stats] of Object.entries(summary.by_agent)) {
    console.log(
      `${id}: ${stats.passed}/${stats.runs} passed (${formatPercent(stats.success_rate)}) · ` +
        `median ${formatDuration(stats.duration_ms_median)} · ` +
        `${formatInt(stats.input_median + stats.output_median)} in+out · ` +
        `${formatInt(stats.cache_read_median)} cache-read · ${formatInt(stats.tokens_median)} total · ` +
        `${formatUsd(stats.cost_usd_median)}`,
    )
  }
}

function printResult(result) {
  const tests = result.tests.total > 0 ? ` · tests ${result.tests.passed}/${result.tests.total}` : ''
  console.log(
    `  ${result.agent}: ${result.status.toUpperCase()} · ${formatDuration(result.duration_ms)} · ` +
      `${formatInt(result.usage.input)} in + ${formatInt(result.usage.output)} out + ` +
      `${formatInt(result.usage.cache_read)} cache-read + ${formatInt(result.usage.cache_write)} cache-write · ` +
      `${formatUsd(result.usage.cost_usd)}${tests}`,
  )
}

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------

function rotate(values, by) {
  if (values.length === 0) return values
  const index = ((by % values.length) + values.length) % values.length
  return [...values.slice(index), ...values.slice(0, index)]
}

function positiveInt(value, flag) {
  const number = Number(value)
  if (!Number.isFinite(number) || number < 1) fail(`${flag} needs a positive number`)
  return number
}

function timestamp() {
  return new Date().toISOString().replace(/[:.]/g, '-').replace('T', '_').slice(0, 19)
}

function writeJson(path, value) {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`, 'utf8')
}

function median(values) {
  if (values.length === 0) return null
  const sorted = [...values].sort((a, b) => a - b)
  const mid = Math.floor(sorted.length / 2)
  return sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid]
}

function formatInt(value) {
  if (value === null || value === undefined || !Number.isFinite(value)) return 'n/a'
  return new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 }).format(value)
}

function formatPercent(value) {
  return `${(value * 100).toFixed(1)}%`
}

function formatUsd(value) {
  if (value === null || value === undefined || !Number.isFinite(value)) return 'n/a'
  return `$${value.toFixed(4)}`
}

function formatDuration(ms) {
  if (ms === null || ms === undefined || !Number.isFinite(ms)) return 'n/a'
  if (ms < 1000) return `${Math.round(ms)}ms`
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)}s`
  const minutes = Math.floor(ms / 60_000)
  const seconds = Math.round((ms % 60_000) / 1000)
  return `${minutes}m${seconds.toString().padStart(2, '0')}s`
}

function tail(text, limit) {
  if (text.length <= limit) return text
  return `…${text.slice(-limit)}`
}

function fail(message) {
  console.error(`benchmark: ${message}`)
  process.exit(1)
}

main().catch((error) => {
  console.error(error instanceof Error ? error.stack : String(error))
  process.exit(1)
})
