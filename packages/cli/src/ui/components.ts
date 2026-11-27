/** Transcript components: a user line, a notice, and the cell card. */

import type { Component } from '@earendil-works/pi-tui'
import { truncateToWidth, visibleWidth } from '@earendil-works/pi-tui'
import { STOPPED } from '@oh-my-fibona/core'
import type { Theme } from './theme.js'

const pad = (width: number) => ' '.repeat(Math.max(0, width))
const clip = (text: string, width: number) => truncateToWidth(text, Math.max(1, width))

function rightAlign(left: string, right: string, width: number): string {
  const gap = width - visibleWidth(left) - visibleWidth(right)
  return gap <= 1 ? `${left} ${right}` : left + pad(gap) + right
}

export class UserView implements Component {
  constructor(
    private readonly theme: Theme,
    private readonly text: string,
  ) {}

  invalidate(): void {}

  render(width: number): string[] {
    const prefix = this.theme.fg('#e8b06a', '❯ ')
    const body = this.text.split('\n')
    return body.map((line, index) => (index === 0 ? prefix : pad(2)) + clip(line, width - 2))
  }
}

export class NoticeView implements Component {
  constructor(
    private readonly theme: Theme,
    private readonly text: string,
    private readonly kind: 'info' | 'error' | 'warn' = 'info',
  ) {}

  invalidate(): void {}

  render(width: number): string[] {
    const color = this.kind === 'error' ? '#e07a7a' : this.kind === 'warn' ? '#e0c07a' : '#7a7a7a'
    const mark = this.kind === 'error' ? '! ' : this.kind === 'warn' ? '! ' : '· '
    const prefix = this.theme.fg(color, mark)
    return this.text.split('\n').map((line, index) => (index === 0 ? prefix : pad(4)) + clip(line, width - 4))
  }
}

export interface CellState {
  number: number
  summary: string
  code: string
  output: string
  error: string | null
  status: 'running' | 'completed' | 'error'
  stopped?: boolean
  startedAt: number
  durationMs?: number
}

export class CellView implements Component {
  readonly state: CellState
  readonly quiet: boolean
  expanded = false
  private theme: Theme

  constructor(theme: Theme, number: number, summary: string, code: string, quiet = false) {
    this.theme = theme
    this.quiet = quiet
    this.state = {
      number,
      summary,
      code,
      output: '',
      error: null,
      status: 'running',
      startedAt: Date.now(),
    }
  }

  appendOutput(text: string): void {
    this.state.output += text
  }

  finish(error: string | null, durationMs: number): void {
    if (error === STOPPED) {
      this.state.stopped = true
      this.state.error = null
      this.state.status = 'completed'
    } else {
      this.state.error = error
      this.state.status = error ? 'error' : 'completed'
    }
    this.state.durationMs = durationMs
  }

  setExpanded(expanded: boolean): void {
    this.expanded = expanded
  }

  invalidate(): void {}

  render(width: number): string[] {
    const t = this.theme
    const inner = Math.max(1, width - 4)
    const lines: string[] = []

    const dot =
      this.state.status === 'error'
        ? t.fg('#e07a7a', '●')
        : this.state.status === 'running'
          ? t.fg('#e8b06a', '◐')
          : t.fg('#8fbf7f', '●')
    const head =
      this.state.number === 0
        ? `${dot} ${t.dim('session')} ${t.dim('bootstrap cell')}`
        : `${dot} ${t.dim(`cell ${this.state.number}`)} ${t.fg('#d7d7d7', clip(this.state.summary, inner - 16))}`
    const tail =
      this.state.number === 0 && !this.state.error
        ? ''
        : this.state.stopped
          ? t.dim('stopped')
          : this.state.status === 'running'
            ? t.dim('running')
            : this.state.status === 'error'
              ? t.fg('#e07a7a', 'failed')
              : t.dim(`${(this.state.durationMs ?? 0) / 1000}s`)
    lines.push(rightAlign(head, tail, width))

    const codeLimit = this.quiet && !this.expanded ? 0 : this.expanded ? 40 : this.state.status === 'running' ? 8 : 4
    const code = this.state.code.replace(/\n+$/, '').split('\n')
    for (const line of code.slice(0, codeLimit)) {
      lines.push(t.fg('#3a3a3a', ' │ ') + t.fg('#c9d6a8', clip(line, inner)))
    }
    if (codeLimit > 0 && code.length > codeLimit) {
      lines.push(t.fg('#3a3a3a', ' │ ') + t.dim(`… +${code.length - codeLimit} lines`))
    }

    const output =
      this.state.number === 0 && !this.expanded && !this.state.error ? '' : this.state.output.replace(/\n+$/, '')
    if (output) {
      const outLines = output.split('\n')
      const limit = this.expanded ? 60 : this.state.status === 'running' ? 8 : 6
      const shown = outLines.slice(Math.max(0, outLines.length - limit))
      if (outLines.length > limit) {
        lines.push(t.dim(`   … ${outLines.length - limit} earlier lines`))
      }
      for (const line of shown) {
        lines.push(t.fg('#3a3a3a', '   ') + clip(line, inner))
      }
    }

    if (this.state.error) {
      const errorLines = this.state.error.replace(/\n+$/, '').split('\n')
      const shown = errorLines.slice(Math.max(0, errorLines.length - (this.expanded ? 40 : 8)))
      if (errorLines.length > shown.length) lines.push(t.dim(`   … ${errorLines.length - shown.length} earlier lines`))
      for (const line of shown) {
        lines.push(t.fg('#e07a7a', ' ! ') + t.fg('#e07a7a', clip(line, inner)))
      }
    }

    lines.push('')
    return lines
  }
}
