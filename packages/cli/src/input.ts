/**
 * Command detection for the prompt.
 *
 * Chinese IMEs often produce a full-width slash (／) and full-width letters
 * (ｍｏｄｅｌ), and some clipboards add a zero-width space before the text. A
 * raw `startsWith('/')` check misses all of those and sends `/quit` to the
 * model as a task. Normalize only for command detection; the task text itself
 * is passed through unchanged.
 */

const LEADING_INVISIBLE = /^[\s\u200b\u2060\ufeff]+/

export function asCommand(raw: string): string | undefined {
  // NFKC maps ／ to /, full-width letters to ASCII, and U+3000 to a space.
  const normalized = raw.normalize('NFKC').replace(LEADING_INVISIBLE, '').replace(/^[∕⁄]/, '/')
  if (!normalized.startsWith('/')) return undefined
  return normalized.trimEnd()
}
