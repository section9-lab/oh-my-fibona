# oh-my-fibona

[![ci](https://github.com/section9-lab/oh-my-fibona/actions/workflows/ci.yml/badge.svg)](https://github.com/section9-lab/oh-my-fibona/actions/workflows/ci.yml)
[![release](https://github.com/section9-lab/oh-my-fibona/actions/workflows/release.yml/badge.svg)](https://github.com/section9-lab/oh-my-fibona/actions/workflows/release.yml)

Fibona in your terminal: **the model writes the next cell of the program it runs.**

This is a terminal product built on three pieces:

- **[pi-tui](https://github.com/earendil-works/pi)** — rendering, editor, key handling, overlays.
- **[pi-ai](https://github.com/earendil-works/pi)** — providers, model catalog, auth, streaming.
- **Fibona's cell loop** — a port of [`FibonaAI/fibona-agent`](https://github.com/FibonaAI/fibona-agent)'s JavaScript core.

The product is not pi's coding agent with a swapped loop. There is no tool-call loop to swap:
Fibona replaces it with code the model writes. A cell runs, calls `call_me` when it needs a
decision, and the model answers with the **next cell**. The host only executes cells, records
history, and repairs failures.

```
you ──▶ cell runs ──▶ await call_me(...) ──▶ model submits next cell
             ▲                                        │
             └──────────── next cell runs ◀────────────┘
```

## Install

Requires **Node >= 22.19** or **Bun >= 1.2**.

Packages are published as **GitHub Release assets**, not to the npm registry.
`/releases/latest/download/` always points at the newest release, so this command
does not change when a new version ships:

```bash
npm install -g https://github.com/section9-lab/oh-my-fibona/releases/latest/download/oh-my-fibona.tgz

# or
bun add -g https://github.com/section9-lab/oh-my-fibona/releases/latest/download/oh-my-fibona.tgz
```

To pin a version, use the versioned asset instead:

```bash
npm install -g https://github.com/section9-lab/oh-my-fibona/releases/download/v0.0.8/oh-my-fibona-0.0.8.tgz
```

The CLI tarball bundles the Fibona core; only `pi-ai` and `pi-tui` come from npm.

The library is a separate asset:

```bash
npm install https://github.com/section9-lab/oh-my-fibona/releases/latest/download/oh-my-fibona-core.tgz
```

From source:

```bash
npm install
npm run build
npm link -w oh-my-fibona     # puts `fibona` and `omf` on PATH
```

Run it in a project directory:

```bash
cd /path/to/project
fibona
```

Or give it a task directly:

```bash
fibona "fix the failing test in src/parser.test.ts"
fibona -p "summarize README.md into notes.md"   # headless, no TUI
```

## Upgrade

```bash
fibona update           # check the latest release and reinstall with the same manager
fibona update --check   # only report
fibona update --manager npm   # override detection (npm | bun)
```

It asks the GitHub API for the newest tag, then reruns `npm install -g` or
`bun add -g` against the stable asset URL. A linked development checkout is left
alone; update the repository instead.

The TUI checks the latest release once per day and prints an
`↑ x.y.z available · run fibona update` line under the banner. Set
`FIBONA_NO_UPDATE_CHECK=1` to skip that check.

## Auth

`pi-ai` reads provider keys from the environment. Set one and go:

```bash
export ANTHROPIC_API_KEY=...
export OPENAI_API_KEY=...
export GEMINI_API_KEY=...
```

Fibona also reads `~/.fibona/auth.json` (same shape as pi's), and **reuses
`~/.pi/agent/auth.json` read-only** when it exists, so an existing pi install works
without copying secrets:

```bash
fibona auth          # what is configured
fibona models        # what this machine can use
fibona -m openai-codex/gpt-6-astra
```

OAuth refreshes are written to `~/.fibona/auth.json`; pi's file is never modified.

## Use

Type a task. The agent decides the cells.

Input helps, like pi's TUI:

- **/** opens slash-command completion; **@** completes file paths.
- **Tab** or **Enter** accepts a completion, **Esc** closes it.
- **Up / Down** walks prompt history when the editor is empty.

Slash commands:

- `/help` — commands and keys
- `/model [provider/model]` — picker, or select directly
- `/models` — list available models
- `/reasoning [level]` — `none|minimal|low|medium|high|xhigh|max`
- `/verbose` — expand or collapse cell cards
- `/cost` — tokens and cost this session
- `/clear`, `/new`, `/quit`

Keys:

- **Enter** submit, **Alt+Enter** newline
- **Ctrl+C** stop the running cell; the next wake asks you for a message. Press it twice to exit.
- **Ctrl+D** exit (empty editor), even while a cell is running or waiting for input
- **Ctrl+O** expand or collapse cells

## What a cell can do

Cells are async JavaScript with a persistent session. There are no built-in tools:
use JavaScript and the runtime's APIs directly.

```js
const { readFile, writeFile } = await import('node:fs/promises')
const { execFile } = await import('node:child_process')

await writeFile('notes.md', '# Notes\n')
print(await readFile('notes.md', 'utf8'))
```

The core four:

- `await call_me(input, params)` — wake the model; the reply is `r.output_text`
- `await call_llm_api(input, params)` — a plain model call, no instructions, no host tool
- `await input(prompt)` — ask the user
- `quit()` — end the run

`globalThis` inside a cell is the session, not the runtime global. `let`/`const`/`function`
stay inside the cell; assignments persist across cells.

A cell that ends without submitting the next one is an error, matching Fibona, and goes through
one repair cell. A run stops after 5 repair cells (`--max-repairs`) so an alternating
error/repair loop cannot run forever.

## Sessions and persistence

Every run appends to a JSONL file:

```
.fibona/sessions/2026-11-27_08-49-33-f0f3ce2c.jsonl
```

Records: `session_start`, `task`, `user`, `cell_start`, `cell_end`, `assistant`, `usage`,
`session_end`. v0.1 records; it does not replay. Replaying cells would repeat their side
effects, and live objects cannot be serialized.

The durable hook is project code:

```
.fibona/bootstrap.js
```

If present, it runs inside every new session **before** the first model call. Put reusable
helpers there:

```js
// .fibona/bootstrap.js
globalThis.todo = async () => (await import('node:fs/promises')).readFile('TODO.md', 'utf8')
globalThis.test = async () => {
  const { execFile } = await import('node:child_process')
  return new Promise((resolve, reject) => {
    execFile('npm', ['test'], (error, stdout, stderr) => (error ? reject(error) : resolve(stdout + stderr)))
  })
}
```

The agent sees them as ordinary functions in scope. This is how experience accumulates
across sessions without pretending a transcript is state.

## Security

Fibona executes model-written JavaScript and shell commands with **your** user permissions.
It is not a sandbox. Run it in a repository you trust, review what it does, and use a
disposable checkout or an external sandbox for untrusted instructions.

## Monorepo

```
packages/core   @oh-my-fibona/core   the cell loop, session env, tools
packages/cli    oh-my-fibona         the terminal app (bin: fibona, omf)
```

`packages/core` is embeddable:

```ts
import { Agent, Mind, SessionEnv, INSTRUCTIONS, buildBootstrap, createTools } from '@oh-my-fibona/core'
```

## Quality

Two tools, split by what they are good at:

- **Biome** formats and runs fast syntax-level lint rules (`biome.json`).
- **ESLint + typescript-eslint** runs type-aware rules and the project's own rules
  (`eslint.config.mjs`, `eslint-rules/`).

```bash
npm run lint       # biome check . && eslint .
npm run lint:fix   # apply both fixers
npm run format     # biome format --write .
npm run ci         # typecheck + lint + test + build
```

The rules that catch AI-generated code are on by default: floating promises,
misused promises, `any`, double assertions (`as unknown as T`), `process.exit`
outside the CLI boundary, restricted imports (`axios`, `lodash`, `chalk`, ...).

To add a project rule, drop a file in `eslint-rules/`, register it in
`eslint-rules/index.mjs`, and enable it in `eslint.config.mjs`. See
`eslint-rules/README.md`.

## Git hooks

Hooks are managed by [lefthook](https://github.com/evilmartians/lefthook) and
install on `npm install` (or `npm run hooks`).

- **pre-commit**: Biome formats/lints staged files, then ESLint fixes and checks them.
  Fixed files are re-staged.
- **pre-push**: reads git's ref list. When a `v*` tag is in the push, it runs
  `npm run ci` and a dry packing run (`node scripts/release.mjs <tag>`) before
  letting the push through.

Skip once with `LEFTHOOK=0 git push --tags`. Force the check on a non-tag push with
`FIBONA_CI_ON_PUSH=1 git push`.

## Benchmark

`benchmark/` compares Fibona with Pi Coding Agent on 16 self-contained Exercism
exercises: success rate, wall time, model/tool steps, tokens, and cost.

```bash
node benchmark/run.mjs --list
node benchmark/run.mjs --model openai-codex/gpt-5.6-luna --thinking medium
```

Each run gets a fresh workspace, the same model and prompt, and grading against
the exercise's own tests (restored from the fixture first). See
`benchmark/README.md` for the dataset pin, metrics, and fairness limits.

## Development

```bash
npm install       # also installs git hooks
npm test          # bun test packages
npm run typecheck
npm run build
npm run dev       # run the CLI from source with Bun
```

## Releasing

The workflow `.github/workflows/release.yml` runs on every `v*` tag. It typechecks,
tests, builds, packs both packages, writes `SHA256SUMS` and install notes, then uploads
them to a GitHub Release. There is no npm publish step.

The script uploads both versioned assets and stable aliases
(`oh-my-fibona.tgz`, `oh-my-fibona-core.tgz`). README uses the aliases, so it
never needs an edit per release.

1. Bump `version` in **both** `packages/core/package.json` and `packages/cli/package.json`.
2. Commit, then tag and push:

```bash
git tag v0.0.8
git push origin v0.0.8
```

Dry-run the packing locally (no upload):

```bash
node scripts/release.mjs v0.0.8   # writes release/
```

The tag must match both package versions; the script stops otherwise.

## License

MIT. See `NOTICE` for the Fibona and pi attributions.
