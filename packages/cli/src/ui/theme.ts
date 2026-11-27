/**
 * A small ANSI theme.
 *
 * pi-tui components take styling functions, so the app owns the palette. No
 * gradient, no background fills outside the selected row: the transcript should
 * read like a terminal, not a dashboard.
 */

import type { EditorTheme, MarkdownTheme, SelectListTheme } from '@earendil-works/pi-tui'

const RESET = '\x1b[0m'

export interface Theme {
  color: boolean
  fg(hex: string, text: string): string
  bg(hex: string, text: string): string
  bold(text: string): string
  dim(text: string): string
  italic(text: string): string
  underline(text: string): string
  logo(text: string): string
  editor: EditorTheme
  select: SelectListTheme
  markdown: MarkdownTheme
}

const PALETTES = {
  dark: {
    text: '#d7d7d7',
    dim: '#7a7a7a',
    faint: '#565656',
    accent: '#e8b06a',
    accent2: '#8fc7e8',
    success: '#8fbf7f',
    error: '#e07a7a',
    warn: '#e0c07a',
    code: '#c9d6a8',
    border: '#3a3a3a',
    selectedBg: '#2a2a2a',
    logo: '#c2643f',
  },
  light: {
    text: '#2b2b2b',
    dim: '#7a7a7a',
    faint: '#a0a0a0',
    accent: '#8a5a12',
    accent2: '#2f6f95',
    success: '#2f7a3a',
    error: '#a03030',
    warn: '#8a6a10',
    code: '#3f5a2a',
    border: '#c8c8c8',
    selectedBg: '#ececec',
    logo: '#a34a2a',
  },
} as const

export type Palette = (typeof PALETTES)['dark']

function ansi(hex: string, background: boolean): string {
  const value = hex.replace('#', '')
  const r = Number.parseInt(value.slice(0, 2), 16)
  const g = Number.parseInt(value.slice(2, 4), 16)
  const b = Number.parseInt(value.slice(4, 6), 16)
  return `\x1b[${background ? 48 : 38};2;${r};${g};${b}m`
}

export function createTheme(mode: 'dark' | 'light' = 'dark', color = true): Theme {
  const palette = PALETTES[mode]
  const paint = (background: boolean) => (hex: string, text: string) =>
    color ? ansi(hex, background) + text + RESET : text
  const fg = paint(false)
  const bg = paint(true)
  const wrap = (start: string) => (text: string) => (color ? start + text + RESET : text)

  const select: SelectListTheme = {
    selectedPrefix: (text) => fg(palette.accent, text),
    selectedText: (text) => (color ? ansi(palette.selectedBg, true) + text + RESET : text),
    description: (text) => fg(palette.dim, text),
    scrollInfo: (text) => fg(palette.faint, text),
    noMatch: (text) => fg(palette.dim, text),
  }

  const markdown: MarkdownTheme = {
    heading: (text) => (color ? '\x1b[1m' : '') + fg(palette.text, text),
    link: (text) => fg(palette.accent2, text),
    linkUrl: (text) => fg(palette.faint, text),
    code: (text) => fg(palette.code, text),
    codeBlock: (text) => fg(palette.code, text),
    codeBlockBorder: (text) => fg(palette.border, text),
    quote: (text) => fg(palette.dim, text),
    quoteBorder: (text) => fg(palette.border, text),
    hr: (text) => fg(palette.border, text),
    listBullet: (text) => fg(palette.accent, text),
    bold: wrap('\x1b[1m'),
    italic: wrap('\x1b[3m'),
    strikethrough: wrap('\x1b[9m'),
    underline: wrap('\x1b[4m'),
    codeBlockIndent: '  ',
  }

  return {
    color,
    fg,
    bg,
    bold: wrap('\x1b[1m'),
    dim: (text) => fg(palette.dim, text),
    italic: wrap('\x1b[3m'),
    underline: wrap('\x1b[4m'),
    logo: (text) => fg(palette.logo, text),
    editor: { borderColor: (text) => fg(palette.border, text), selectList: select },
    select,
    markdown,
  }
}

export function detectColor(env: NodeJS.ProcessEnv = process.env, isTTY = process.stdout.isTTY): boolean {
  if (env.NO_COLOR !== undefined && env.NO_COLOR !== '') return false
  if (env.FORCE_COLOR === '0') return false
  if (env.TERM === 'dumb') return false
  if (env.FORCE_COLOR && env.FORCE_COLOR !== '0') return true
  return Boolean(isTTY)
}

export function detectMode(env: NodeJS.ProcessEnv = process.env): 'dark' | 'light' {
  const value = env.FIBONA_THEME?.toLowerCase()
  return value === 'light' ? 'light' : 'dark'
}
