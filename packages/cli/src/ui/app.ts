/**
 * The terminal product.
 *
 * Layout: transcript, status line, editor. The transcript is a list of cell
 * cards, not a chat: Fibona's unit of work is the cell, and the model's reply is
 * printed by the cell itself once it resumes.
 */

import type { Api, Model } from '@earendil-works/pi-ai'
import type { OverlayHandle, SelectItem, SlashCommand } from '@earendil-works/pi-tui'
import {
  Box,
  CombinedAutocompleteProvider,
  Container,
  Editor,
  Input,
  matchesKey,
  ProcessTerminal,
  SelectList,
  Spacer,
  Text,
  TuiMainScreen,
  truncateToWidth,
} from '@earendil-works/pi-tui'
import type { ModelObserver, ReasoningEffort } from '@oh-my-fibona/core'
import { Agent, buildBootstrap, createTools, formatError, INSTRUCTIONS, Mind, SessionEnv } from '@oh-my-fibona/core'
import type { FibonaConfig } from '../config.js'
import { loadConfig, saveConfig } from '../config.js'
import { asCommand } from '../input.js'
import type { Catalog } from '../models.js'
import { groupByProvider, modelLabel, modelName } from '../models.js'
import { readProjectBootstrap, SessionStore } from '../session/store.js'
import { cachedLatestRelease, compareVersions } from '../update.js'
import { LogoView } from './banner.js'
import { AtFileAutocomplete, findExecutable } from './completion.js'
import { CellView, NoticeView, UserView } from './components.js'
import type { Theme } from './theme.js'
import { createTheme, detectColor, detectMode } from './theme.js'

const SPINNER = ['·', '✢', '✳', '✶', '✻', '✽', '✻', '✶', '✳', '✢']

function isInfrastructure(number: number, summary: string): boolean {
  return (
    number === 0 ||
    summary.startsWith('Repair the failed cell.') ||
    summary.startsWith('Wait for the user after a stop.')
  )
}
const REASONING_LEVELS: ReasoningEffort[] = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']

export interface AppOptions {
  cwd: string
  catalog: Catalog
  model: Model<Api>
  available: readonly Model<Api>[]
  config: FibonaConfig
  version: string
  reasoning: ReasoningEffort
  lowestReasoning: ReasoningEffort
  verbose: boolean
}

export class FibonaApp {
  private readonly terminal = new ProcessTerminal()
  private readonly ui: TuiMainScreen
  private readonly theme: Theme
  private readonly transcript = new Container()
  private readonly status: Text
  private readonly activity: Text
  private readonly editor: Editor

  private readonly cwd: string
  private readonly catalog: Catalog
  private readonly version: string
  private readonly config: FibonaConfig
  private available: readonly Model<Api>[]
  private model: Model<Api>
  private reasoning: ReasoningEffort
  private readonly lowestReasoning: ReasoningEffort
  private verbose: boolean

  private session: SessionStore | undefined
  private agent: Agent | undefined
  private activeCell: CellView | undefined
  private readonly cells: CellView[] = []
  private pendingInput: ((text: string) => void) | undefined
  private readonly queue: string[] = []
  private running = false
  private exiting = false
  private spinner: NodeJS.Timeout | undefined
  private frame = 0
  private busyLabel = ''
  private preview = ''
  private thinkingChars = 0
  private startedAt = 0
  private usage = { input: 0, output: 0, cost: 0 }
  private lastCtrlC = 0
  private picker: { input: Input; list: SelectList; handle: OverlayHandle } | undefined
  private updateLine: Text | undefined

  constructor(options: AppOptions) {
    this.cwd = options.cwd
    this.catalog = options.catalog
    this.version = options.version
    this.config = options.config
    this.available = options.available
    this.model = options.model
    this.reasoning = options.reasoning
    this.lowestReasoning = options.lowestReasoning
    this.verbose = options.verbose

    this.theme = createTheme(detectMode(), detectColor())
    this.ui = new TuiMainScreen(this.terminal, false, undefined)
    this.status = new Text('', 1, 0)
    this.activity = new Text('', 1, 0)
    this.editor = new Editor(this.ui, this.theme.editor, { paddingX: 1 })
    this.editor.onSubmit = (text) => {
      void this.submit(text)
    }
    const fd = findExecutable('fd') ?? findExecutable('fdfind')
    const combined = new CombinedAutocompleteProvider(this.autocompleteCommands(), this.cwd, fd ?? null)
    // pi's provider needs `fd` for `@` paths; fall back to our own walker when it is absent.
    this.editor.setAutocompleteProvider(fd ? combined : new AtFileAutocomplete(this.cwd, combined))

    this.ui.addChild(this.transcript)
    this.ui.addChild(this.status)
    this.ui.addChild(this.activity)
    this.ui.addChild(this.editor)

    this.ui.addInputListener((data) => {
      if (this.picker) {
        const { input, list } = this.picker
        if (matchesKey(data, 'escape') || matchesKey(data, 'ctrl+c')) {
          this.closePicker()
          return { consume: true }
        }
        if (
          matchesKey(data, 'up') ||
          matchesKey(data, 'down') ||
          matchesKey(data, 'pageUp') ||
          matchesKey(data, 'pageDown') ||
          matchesKey(data, 'enter')
        ) {
          list.handleInput(data)
          this.ui.requestRender()
          return { consume: true }
        }
        input.handleInput(data)
        list.setFilter(input.getValue())
        this.ui.requestRender()
        return { consume: true }
      }
      if (matchesKey(data, 'ctrl+c')) {
        this.onCtrlC()
        return { consume: true }
      }
      if (matchesKey(data, 'ctrl+d')) {
        // Exit from any state (running, waiting for input, idle) when the editor is empty.
        if (this.editor.getText().length === 0) {
          this.dispose('ctrl+d')
          return { consume: true }
        }
        return undefined
      }
      if (matchesKey(data, 'ctrl+o')) {
        this.toggleVerbose()
        return { consume: true }
      }
      return undefined
    })
  }

  get currentModel(): Model<Api> {
    return this.model
  }

  async start(task?: string): Promise<void> {
    this.ui.start()
    this.ui.setFocus(this.editor)
    this.terminal.setTitle(`fibona · ${modelLabel(this.model)}`)
    this.welcome()
    this.renderStatus()
    void this.refreshUpdate()
    if (task?.trim()) await this.submit(task.trim())
  }

  private welcome(): void {
    this.transcript.addChild(new LogoView(this.theme))
    this.appendText(
      `${this.theme.dim(`v${this.version}`)}  ${this.theme.dim('the model writes the next cell of the program it runs')}`,
      1,
    )
    this.appendNotice(`model ${modelLabel(this.model)} · reasoning ${this.reasoning}`, 'info')
    this.updateLine = new Text(this.theme.dim('checking for updates…'), 1, 0)
    this.transcript.addChild(this.updateLine)
    this.appendNotice(this.cwd, 'info')
    if (readProjectBootstrap(this.cwd)) this.appendNotice('.fibona/bootstrap.js loaded for this project', 'info')
    this.appendNotice('Ctrl+C stop · Ctrl+D exit · Ctrl+O expand cells · / commands · @ files', 'info')
    this.appendBlank()
  }

  private async refreshUpdate(): Promise<void> {
    const latest = await cachedLatestRelease()
    if (this.exiting || !this.updateLine) return
    if (!latest) {
      this.updateLine.setText(this.theme.dim('update check unavailable'))
    } else if (compareVersions(this.version, latest.version) < 0) {
      this.updateLine.setText(
        `${this.theme.fg('#e0c07a', `↑ ${latest.version} available`)} ${this.theme.dim('· run')} ${this.theme.bold('fibona update')}`,
      )
    } else {
      this.updateLine.setText(this.theme.dim(`up to date · v${this.version}`))
    }
    this.ui.requestRender()
  }

  private autocompleteCommands(): SlashCommand[] {
    return [
      { name: 'help', description: 'Show commands and keys' },
      {
        name: 'model',
        description: 'Choose a model',
        argumentHint: '[provider/model]',
        getArgumentCompletions: (prefix) => {
          const query = prefix.trim().toLowerCase()
          return this.available
            .filter((model) => modelLabel(model).toLowerCase().includes(query))
            .slice(0, 50)
            .map((model) => ({
              value: modelLabel(model),
              label: modelLabel(model),
              description: modelName(model),
            }))
        },
      },
      { name: 'models', description: 'List available models' },
      {
        name: 'reasoning',
        description: 'Set the thinking level',
        argumentHint: REASONING_LEVELS.join('|'),
        getArgumentCompletions: (prefix) =>
          REASONING_LEVELS.filter((level) => level.startsWith(prefix.trim())).map((level) => ({
            value: level,
            label: level,
          })),
      },
      { name: 'verbose', description: 'Expand or collapse cell cards' },
      { name: 'cost', description: 'Tokens and cost this session' },
      { name: 'clear', description: 'Clear the transcript' },
      { name: 'new', description: 'Start a new session file' },
      { name: 'quit', description: 'Exit' },
    ]
  }

  // ---------------------------------------------------------------- input

  private async submit(raw: string): Promise<void> {
    if (this.exiting) return
    const command = asCommand(raw)
    if (command) {
      this.command(command)
      return
    }
    const text = raw.trim()
    if (!text) return

    this.session?.append({ type: 'user', text })

    if (this.pendingInput) {
      const resolve = this.pendingInput
      this.pendingInput = undefined
      this.append(new UserView(this.theme, text))
      this.busyLabel = 'resuming'
      resolve(text)
      this.renderStatus()
      return
    }

    if (this.running) {
      this.queue.push(text)
      this.append(new UserView(this.theme, text))
      this.appendNotice('Queued for the next input() request.', 'info')
      return
    }

    this.append(new UserView(this.theme, text))
    this.appendBlank()
    await this.runTask(text)
  }

  private readInput(prompt: string): Promise<string> {
    const queued = this.queue.shift()
    if (queued !== undefined) {
      this.append(new UserView(this.theme, queued))
      return Promise.resolve(queued)
    }
    this.busyLabel = prompt.trim() ? truncateToWidth(prompt.trim(), 72) : 'waiting for your message'
    this.renderStatus()
    return new Promise((resolve) => {
      this.pendingInput = resolve
    })
  }

  private onCtrlC(): void {
    if (this.ui.hasOverlay()) {
      this.ui.hideOverlay()
      this.ui.setFocus(this.editor)
      return
    }

    // A second Ctrl+C within 1.5s exits from any state. This must be checked
    // before the "waiting for input" branch, otherwise a cell blocked in
    // input() would trap the user forever.
    const now = Date.now()
    if (now - this.lastCtrlC < 1500) {
      this.dispose('ctrl+c')
      return
    }
    this.lastCtrlC = now

    if (this.pendingInput) {
      this.appendNotice('Waiting for your message. Ctrl+C again or Ctrl+D to exit.', 'warn')
      return
    }
    if (this.running) {
      try {
        this.agent?.stop()
      } catch {
        // Stopping must not break input handling.
      }
      this.appendNotice('Stopped. Type a message to continue, or press Ctrl+C again to exit.', 'warn')
      this.renderStatus()
      return
    }
    if (this.editor.getText().length > 0) {
      this.editor.setText('')
      this.ui.requestRender()
      return
    }
    this.appendNotice('Press Ctrl+C again to exit, or Ctrl+D with an empty editor.', 'warn')
  }

  private toggleVerbose(): void {
    this.verbose = !this.verbose
    for (const cell of this.cells) cell.setExpanded(this.verbose)
    this.appendNotice(this.verbose ? 'Cells expanded.' : 'Cells collapsed.', 'info')
    this.ui.requestRender()
  }

  // ---------------------------------------------------------------- run

  private async runTask(task: string): Promise<void> {
    const cwd = this.cwd
    this.session ??= SessionStore.open({
      cwd,
      model: modelLabel(this.model),
      reasoning: this.reasoning,
      version: this.version,
    })
    this.session.append({ type: 'task', text: task })

    const model = this.model
    const mind = new Mind({
      models: this.catalog.models,
      model,
      instructions: INSTRUCTIONS,
      lowestReasoningEffort: this.lowestReasoning,
      reasoningEffort: this.reasoning,
    })
    const env = new SessionEnv({
      cwd,
      stdout: () => {},
      stderr: () => {},
      readInput: (prompt = '') => this.readInput(prompt),
    })
    env.bind({ task })
    const tools = createTools({
      cwd,
      onOutput: (text) => {
        this.activeCell?.appendOutput(text)
        this.ui.requestRender()
      },
    })

    const observer: ModelObserver = {
      onRoundStart: () => {
        this.preview = ''
        this.thinkingChars = 0
        this.startedAt = Date.now()
        this.setBusy('thinking')
      },
      onThinkingDelta: (text) => {
        this.thinkingChars += text.length
        this.setBusy('thinking')
      },
      onTextDelta: (text) => {
        this.preview += text
        this.setBusy('replying')
      },
      onRoundEnd: (_round, text) => {
        this.busyLabel = 'thinking done'
        if (text.trim()) {
          this.session?.append({ type: 'assistant', text: text.slice(0, 40_000) })
        }
        this.renderStatus()
      },
      onUsage: (usage) => {
        this.usage.input += usage.input
        this.usage.output += usage.output
        this.usage.cost += usage.cost
        this.renderStatus()
      },
      onToolCall: (name) => {
        if (name === 'set_next_cell') this.busyLabel = 'next cell scheduled'
        this.renderStatus()
      },
      onError: () => {
        this.busyLabel = 'model error'
        this.renderStatus()
      },
    }

    const agent = new Agent(mind, {
      maxFailures: this.config.maxFailures ?? 5,
      tools,
      log: (record) => this.session?.append({ type: 'log', ...record }),
    })
    this.agent = agent
    this.running = true
    this.setBusy('starting')
    this.renderStatus()

    try {
      await agent.run(buildBootstrap(readProjectBootstrap(cwd)), {
        env,
        observer,
        onEvent: (event) => {
          if (event.type === 'cell_output') {
            this.activeCell?.appendOutput(event.text)
            this.ui.requestRender()
          }
          if (event.type === 'run_end' && event.reason === 'incomplete') {
            this.appendNotice(
              'The model stopped without printing or scheduling another cell. Send a message to continue.',
              'info',
            )
          }
        },
        onCell: (number, summary, code) => {
          const card = new CellView(this.theme, number, summary, code, isInfrastructure(number, summary))
          card.setExpanded(this.verbose)
          this.cells.push(card)
          this.transcript.addChild(card)
          this.activeCell = card
          this.session?.append({ type: 'cell_start', number, summary, code })
          this.setBusy(`running cell ${number}`)
          this.ui.requestRender()
        },
        onResult: (number, result) => {
          const card = this.activeCell
          card?.finish(result.error, Date.now() - card.state.startedAt)
          this.session?.append({
            type: 'cell_end',
            number,
            status: result.error ? 'error' : 'completed',
            output: card?.state.output ?? result.output,
            error: result.error,
            durationMs: card?.state.durationMs,
          })
          this.activeCell = undefined
          this.busyLabel = ''
          this.ui.requestRender()
        },
      })
    } catch (error) {
      this.appendNotice(formatError(error).split('\n').slice(0, 8).join('\n'), 'error')
      this.session?.append({ type: 'run_error', error: formatError(error) })
    } finally {
      this.running = false
      this.agent = undefined
      this.activeCell = undefined
      this.pendingInput = undefined
      this.setBusy(undefined)
      this.appendBlank()
      this.renderStatus()
      if (this.queue.length > 0 && !this.exiting) {
        const next = this.queue.shift()
        if (next !== undefined) await this.runTask(next)
      }
    }
  }

  // ---------------------------------------------------------------- commands

  private command(line: string): void {
    const [first = '', ...rest] = line.slice(1).split(/\s+/)
    const name = first.toLowerCase()
    const arg = rest.join(' ').trim()
    switch (name) {
      case 'help':
      case '?':
        this.appendNotice(
          [
            'Commands',
            '  /model [provider/model]  choose a model (no argument opens the picker)',
            '  /models                  list available models',
            '  /reasoning [level]       none|minimal|low|medium|high|xhigh|max',
            '  /verbose                 expand or collapse cell cards (Ctrl+O)',
            '  /cost                    tokens and cost this session',
            '  /clear                   clear the transcript',
            '  /new                     start a new session file',
            '  /quit                    exit',
            '',
            'Type / for commands, @ for files. Tab or Enter completes.',
            '',
            'Task input goes to the agent; it decides the cells.',
          ].join('\n'),
          'info',
        )
        return
      case 'model':
        if (!arg) {
          this.openModelPicker()
          return
        }
        this.selectModel(arg)
        return
      case 'models':
        this.appendNotice(
          groupByProvider(this.available)
            .map((group) => `${group.provider}: ${group.models.map((model) => model.id).join(', ')}`)
            .join('\n'),
          'info',
        )
        return
      case 'reasoning':
        if (!arg) {
          this.appendNotice(`reasoning: ${this.reasoning}`, 'info')
          return
        }
        if (!REASONING_LEVELS.includes(arg as ReasoningEffort)) {
          this.appendNotice(`Unknown level ${arg}. Use ${REASONING_LEVELS.join('|')}.`, 'error')
          return
        }
        this.reasoning = arg as ReasoningEffort
        saveConfig({ ...loadConfig(), reasoning: this.reasoning })
        this.appendNotice(`Reasoning for the next message: ${this.reasoning}`, 'info')
        this.renderStatus()
        return
      case 'verbose':
        this.toggleVerbose()
        return
      case 'cost':
        this.appendNotice(
          `input ${this.usage.input} · output ${this.usage.output} tokens · $${this.usage.cost.toFixed(4)}`,
          'info',
        )
        return
      case 'clear':
        this.transcript.clear()
        this.cells.length = 0
        this.renderStatus()
        this.ui.requestRender()
        return
      case 'new':
        this.session?.close('new session')
        this.session = undefined
        this.transcript.clear()
        this.cells.length = 0
        this.appendNotice('New session.', 'info')
        return
      case 'quit':
      case 'exit':
        this.dispose('quit command')
        return
      default:
        this.appendNotice(`Unknown command /${name}. Try /help.`, 'error')
    }
  }

  private openModelPicker(): void {
    const items: SelectItem[] = this.available.map((model) => ({
      value: modelLabel(model),
      label: modelLabel(model),
      description: modelName(model),
    }))
    if (items.length === 0) {
      this.appendNotice('No model has configured auth. Set a provider API key and restart.', 'error')
      return
    }
    const list = new SelectList(items, 14, this.theme.select, { maxPrimaryColumnWidth: 48 })
    const input = new Input({ prompt: 'filter: ', placeholder: 'type to narrow' })
    const box = new Box(1, 1, (text) => this.theme.bg('#1b1b1b', text))
    box.addChild(new Text(this.theme.bold('Select model'), 0, 0))
    box.addChild(input)
    box.addChild(list)
    box.addChild(new Text(this.theme.dim('type to filter · ↑/↓ · Enter · Esc'), 0, 0))
    const handle = this.ui.showOverlay(box, {
      width: '90%',
      minWidth: 40,
      maxHeight: '80%',
      anchor: 'center',
      margin: 1,
    })
    this.picker = { input, list, handle }
    list.onSelect = (item) => {
      this.closePicker()
      this.selectModel(item.value)
    }
    list.onCancel = () => this.closePicker()
    input.onEscape = () => this.closePicker()
    this.ui.setFocus(input)
    this.ui.requestRender()
  }

  private closePicker(): void {
    this.picker?.handle.hide()
    this.picker = undefined
    this.ui.setFocus(this.editor)
    this.ui.requestRender()
  }

  private selectModel(spec: string): void {
    const lowered = spec.toLowerCase()
    const exact =
      this.available.find((candidate) => modelLabel(candidate) === spec) ??
      this.available.find((candidate) => candidate.id === spec)
    const matches = this.available.filter((candidate) => modelLabel(candidate).toLowerCase().includes(lowered))
    const model = exact ?? (matches.length === 1 ? matches[0] : undefined)
    if (!model) {
      this.appendNotice(
        matches.length > 1
          ? `${matches.length} models match ${spec}. Be more specific, or use /model without an argument.`
          : `No available model matches ${spec}. Try /models.`,
        'error',
      )
      return
    }
    this.model = model
    saveConfig({ ...loadConfig(), model: modelLabel(model) })
    this.terminal.setTitle(`fibona · ${modelLabel(model)}`)
    this.appendNotice(`Model<Api>: ${modelLabel(model)} (applies to the next message)`, 'info')
    this.renderStatus()
  }

  // ---------------------------------------------------------------- rendering

  private append(component: CellView | UserView | NoticeView): void {
    this.transcript.addChild(component)
    this.ui.requestRender()
  }

  private appendNotice(text: string, kind: 'info' | 'error' | 'warn'): void {
    this.transcript.addChild(new NoticeView(this.theme, text, kind))
    this.ui.requestRender()
  }

  private appendBlank(): void {
    this.transcript.addChild(new Spacer(1))
    this.ui.requestRender()
  }

  private appendText(text: string, paddingX = 1): void {
    this.transcript.addChild(new Text(text, paddingX, 0))
    this.ui.requestRender()
  }

  private setBusy(label: string | undefined): void {
    if (label === undefined) {
      this.busyLabel = ''
      if (this.spinner) {
        clearInterval(this.spinner)
        this.spinner = undefined
      }
      this.renderStatus()
      return
    }
    this.busyLabel = label
    if (!this.spinner) {
      this.startedAt = this.startedAt || Date.now()
      this.spinner = setInterval(() => {
        this.frame = (this.frame + 1) % SPINNER.length
        this.renderStatus()
        this.ui.requestRender()
      }, 120)
      this.spinner.unref?.()
    }
    this.renderStatus()
  }

  private taskCellCount(): number {
    return this.cells.filter((cell) => !cell.quiet).length
  }

  private renderStatus(): void {
    const t = this.theme
    const parts = [
      t.bold(t.fg('#e8b06a', 'fibona')),
      t.fg('#d7d7d7', modelLabel(this.model)),
      t.dim(this.reasoning),
      t.dim(`${this.taskCellCount()} cell${this.taskCellCount() === 1 ? '' : 's'}`),
    ]
    if (this.usage.input || this.usage.output) {
      parts.push(t.dim(`${this.usage.input + this.usage.output} tok · $${this.usage.cost.toFixed(4)}`))
    }
    if (this.pendingInput) parts.push(t.fg('#e0c07a', 'waiting for input'))
    this.status.setText(parts.join(t.dim(' · ')))

    if (this.busyLabel) {
      const spin = t.fg('#e8b06a', SPINNER[this.frame] ?? '·')
      const waiting = Boolean(this.pendingInput)
      const elapsed = !waiting && this.startedAt ? ` ${((Date.now() - this.startedAt) / 1000).toFixed(1)}s` : ''
      const extra = this.thinkingChars ? ` · ${this.thinkingChars} thinking chars` : ''
      const preview = this.preview ? ` · ${truncateToWidth(this.preview.replace(/\s+/g, ' ').trim(), 80)}` : ''
      const hint = waiting ? t.dim(' · Ctrl+D to exit') : ''
      this.activity.setText(`${spin} ${t.dim(this.busyLabel)}${t.dim(elapsed + extra)}${t.dim(preview)}${hint}`)
    } else {
      this.activity.setText(t.dim('ready · /help'))
    }
    this.ui.requestRender()
  }

  dispose(reason: string): void {
    if (this.exiting) return
    this.exiting = true
    this.session?.close(reason)
    try {
      this.pendingInput?.('')
    } catch {
      // ignore
    }
    try {
      this.ui.stop()
    } finally {
      process.exit(0)
    }
  }
}
