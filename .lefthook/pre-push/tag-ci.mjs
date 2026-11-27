#!/usr/bin/env node
/**
 * Local CI before a tag push (lefthook pre-push script).
 *
 * Git hands `pre-push` one line per ref: <local ref> <local sha> <remote ref> <remote sha>.
 * When any of them is a `refs/tags/v*` tag, run the same checks as CI plus a
 * dry packing run, so a bad tag never reaches GitHub.
 *
 * LEFTHOOK=0 git push ...   skip the hook entirely
 * FIBONA_CI_ON_PUSH=1       run the checks for a non-tag push too
 */

import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'

function readStdin() {
  try {
    return readFileSync(0, 'utf8')
  } catch {
    return ''
  }
}

const lines = readStdin()
  .split('\n')
  .map((line) => line.trim())
  .filter(Boolean)

const tags = lines
  .map((line) => line.split(/\s+/))
  .filter((parts) => parts.length >= 4 && parts[0]?.startsWith('refs/tags/v'))
  .map((parts) => parts[0].slice('refs/tags/'.length))

if (tags.length === 0 && process.env.FIBONA_CI_ON_PUSH !== '1') {
  console.log('pre-push: no v* tag in this push; skipping CI (LEFTHOOK=0 skips all hooks)')
  process.exit(0)
}

const tag = tags[0] ?? `v${process.env.npm_package_version ?? '0.0.0'}`
console.log(`pre-push: tag ${tag} detected; running CI checks`)

try {
  execFileSync('npm', ['run', 'ci'], { stdio: 'inherit' })
  execFileSync('node', ['scripts/release.mjs', tag], { stdio: 'inherit' })
  console.log(`pre-push: all checks passed for ${tag}`)
} catch {
  console.error('\npre-push: checks failed; the tag was not pushed.')
  console.error('Fix the errors above, or skip the hook once with LEFTHOOK=0 git push --tags')
  process.exit(1)
}
