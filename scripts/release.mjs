#!/usr/bin/env node
/**
 * Pack both workspace packages and write the release assets.
 *
 * Usage:
 *   node scripts/release.mjs v0.0.8        # local dry run
 *   GITHUB_REF_NAME=v0.0.8 node scripts/release.mjs
 *
 * Output in release/:
 *   oh-my-fibona-<version>.tgz        the CLI (core is bundled in)
 *   oh-my-fibona-core-<version>.tgz   the library
 *   oh-my-fibona.tgz                  same CLI, stable name for /releases/latest
 *   oh-my-fibona-core.tgz             same library, stable name
 *   SHA256SUMS
 *   RELEASE_NOTES.md
 */

import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { copyFileSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const out = join(root, 'release')
const tag = process.env.GITHUB_REF_NAME ?? process.argv[2]

function fail(message) {
  console.error(`release: ${message}`)
  process.exit(1)
}

function readPackage(path) {
  return JSON.parse(readFileSync(join(root, path), 'utf8'))
}

if (!tag) fail('pass a tag, e.g. node scripts/release.mjs v0.0.8')
if (!/^v\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(tag)) fail(`tag ${tag} is not v<major>.<minor>.<patch>`)

const version = tag.slice(1)
const core = readPackage('packages/core/package.json')
const cli = readPackage('packages/cli/package.json')

for (const pkg of [core, cli]) {
  if (pkg.version !== version) {
    fail(`${pkg.name} is ${pkg.version} but the tag is ${tag}; bump both packages first`)
  }
}
if (cli.dependencies?.['@oh-my-fibona/core']) {
  fail('oh-my-fibona must not depend on @oh-my-fibona/core at runtime; the CLI bundles it')
}
if (!cli.dependencies?.['@earendil-works/pi-ai'] || !cli.dependencies?.['@earendil-works/pi-tui']) {
  fail('oh-my-fibona is missing its pi-ai/pi-tui dependencies')
}

const repo = (() => {
  const url = typeof cli.repository === 'string' ? cli.repository : (cli.repository?.url ?? '')
  const match = url.match(/github\.com[/:]([^/]+)\/([^/.]+)/)
  return match ? `${match[1]}/${match[2]}` : (process.env.GITHUB_REPOSITORY ?? 'section9-lab/oh-my-fibona')
})()

execFileSync('npm', ['run', 'build', '-w', '@oh-my-fibona/core'], { cwd: root, stdio: 'inherit' })

rmSync(out, { recursive: true, force: true })
mkdirSync(out, { recursive: true })

execFileSync('npm', ['pack', '-w', '@oh-my-fibona/core', '--pack-destination', out], {
  cwd: root,
  stdio: 'inherit',
})
execFileSync('npm', ['pack', '-w', 'oh-my-fibona', '--pack-destination', out], {
  cwd: root,
  stdio: 'inherit',
})

const versioned = [`oh-my-fibona-${version}.tgz`, `oh-my-fibona-core-${version}.tgz`]
const packed = readdirSync(out)
  .filter((file) => file.endsWith('.tgz'))
  .sort()
for (const file of versioned) {
  if (!packed.includes(file)) fail(`expected ${file}; got ${packed.join(', ') || 'nothing'}`)
}

// Stable names so `/releases/latest/download/<name>` always works without
// changing README install instructions on every release.
copyFileSync(join(out, `oh-my-fibona-${version}.tgz`), join(out, 'oh-my-fibona.tgz'))
copyFileSync(join(out, `oh-my-fibona-core-${version}.tgz`), join(out, 'oh-my-fibona-core.tgz'))

const tarballs = readdirSync(out)
  .filter((file) => file.endsWith('.tgz'))
  .sort()

const sha256 = (file) =>
  createHash('sha256')
    .update(readFileSync(join(out, file)))
    .digest('hex')
writeFileSync(join(out, 'SHA256SUMS'), `${tarballs.map((file) => `${sha256(file)}  ${file}`).join('\n')}\n`)

const base = `https://github.com/${repo}/releases/download/${tag}`
const latest = `https://github.com/${repo}/releases/latest/download`
const notes = `# oh-my-fibona ${tag}

Fibona in your terminal: the model writes the next cell of the program it runs.
Built on \`@earendil-works/pi-tui\` and \`@earendil-works/pi-ai\`.

## Install the CLI

Requires Node >= 22.19 or Bun >= 1.2.

\`\`\`bash
npm install -g ${latest}/oh-my-fibona.tgz
# or
bun add -g ${latest}/oh-my-fibona.tgz
\`\`\`

Pin a version when you need to:

\`\`\`bash
npm install -g ${base}/oh-my-fibona-${version}.tgz
\`\`\`

The CLI tarball bundles the Fibona core. It installs only \`pi-ai\` and \`pi-tui\`
from the public npm registry.

Upgrade later with:

\`\`\`bash
fibona update
\`\`\`

## Install the library

\`\`\`bash
npm install ${latest}/oh-my-fibona-core.tgz
# pinned: ${base}/oh-my-fibona-core-${version}.tgz
\`\`\`

\`\`\`ts
import { Agent, Mind, SessionEnv, INSTRUCTIONS, buildBootstrap, createTools } from '@oh-my-fibona/core'
\`\`\`

## Verify

\`\`\`bash
shasum -a 256 -c SHA256SUMS
\`\`\`

Attached files: ${tarballs.join(', ')}, \`SHA256SUMS\`.
`

writeFileSync(join(out, 'RELEASE_NOTES.md'), notes)
console.log(`\nrelease assets in ${out}:`)
for (const file of [...tarballs, 'SHA256SUMS', 'RELEASE_NOTES.md']) console.log(`  ${file}`)
