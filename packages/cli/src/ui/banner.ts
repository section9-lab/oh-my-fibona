/**
 * Startup banner.
 *
 * The mark and the wordmark are a terminal trace of Fibona Agent's official
 * header (assets/fibona-header.png, MIT): the spiral icon, plus "FIBONA" drawn
 * with the same chunky proportions. "AGENT" is kept as a small suffix because a
 * faithful 12-letter glyph run does not fit a terminal without turning to mush.
 */

import type { Component } from '@earendil-works/pi-tui'
import { truncateToWidth } from '@earendil-works/pi-tui'
import type { Theme } from './theme.js'

const ICON = [
  ' █    ▄▄██▄▄',
  '██  ▄█▀▀  ▀██',
  '██  ██  ▄▄  ██',
  '██  ▀█▄▄██  ██',
  '▀█▄   ▀▀▀   ██',
  ' ▀█▄▄     ▄██',
  '   ▀▀█████▀',
]

const WORDMARK = [
  '███████╗██╗██████╗  ██████╗ ███╗   ██╗ █████╗',
  '██╔════╝██║██╔══██╗██╔═══██╗████╗  ██║██╔══██╗',
  '█████╗  ██║██████╔╝██║   ██║██╔██╗ ██║███████║',
  '██╔══╝  ██║██╔══██╗██║   ██║██║╚██╗██║██╔══██║',
  '██║     ██║██████╔╝╚██████╔╝██║ ╚████║██║  ██║',
  '╚═╝     ╚═╝╚═════╝  ╚═════╝ ╚═╝  ╚═══╝╚═╝  ╚═╝',
]

const ICON_WIDTH = 14
const MIN_WIDTH = 76

export class LogoView implements Component {
  constructor(private readonly theme: Theme) {}

  invalidate(): void {}

  render(width: number): string[] {
    if (width < MIN_WIDTH) {
      return [this.theme.logo('fibona'), this.theme.dim('agent')]
    }

    const lines: string[] = []
    for (let index = 0; index < Math.max(ICON.length, WORDMARK.length); index += 1) {
      const icon = (ICON[index] ?? '').padEnd(ICON_WIDTH)
      const word = WORDMARK[index] ?? ''
      const raw = index < ICON.length ? `${icon}    ${word}`.trimEnd() : `    ${word}`.trimEnd()
      if (index === WORDMARK.length - 1) {
        lines.push(`${this.theme.logo(raw)}   ${this.theme.dim('AGENT')}`)
      } else {
        lines.push(this.theme.logo(raw))
      }
    }
    return lines.map((line) => truncateToWidth(line, width))
  }
}
