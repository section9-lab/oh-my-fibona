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
Install straight from the release URL (replace `v0.1.0` with the tag you want):

```bash
npm install -g https://github.com/section9-lab/oh-my-fibona/releases/download/v0.1.0/oh-my-fibona-0.1.0.tgz

# or
bun add -g https://github.com/section9-lab/oh-my-fibona/releases/download/v0.1.0/oh-my-fibona-0.1.0.tgz
```

The CLI tarball bundles the Fibona core; only `pi-ai` and `pi-tui` come from npm.

The library is a separate asset:

```bash
npm install https://github.com/section9-lab/oh-my-fibona/releases/download/v0.1.0/oh-my-fibona-core-0.1.0.tgz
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

Type a task. The agent decides the cells. Slash commands:

- `/help` — commands and keys
- `/model [provider/model]` — picker, or select directly
- `/models` — list available models
- `/reasoning [level]` — `none|minimal|low|medium|high|xhigh|max`
- `/verbose` — expand or collapse cell cards
- `/cost` — tokens and cost this session
- `/clear`, `/new`, `/quit`

Keys:

- **Enter** submit, **Alt+Enter** newline
- **Ctrl+C** stop the running cell; the next wake asks you for a message
- **Ctrl+D** exit (empty editor)
- **Ctrl+O** expand or collapse cells

## What a cell can do

Cells are async JavaScript with a persistent session. These are plain functions, not tool schemas:

| function | purpose |
| --- | --- |
| `read(path, {offset, limit})` | read a file |
| `write(path, content)` | write a file |
| `edit(path, old, new, {replaceAll})` | replace exactly one occurrence |
| `bash(command, {cwd, timeoutMs})` | run a shell command |
| `ls(path)` | list a directory |
| `sleep(ms)` | wait |

Plus the core four:

- `await call_me(input, params)` — wake the model; the reply is `r.output_text`
- `await call_llm_api(input, params)` — a plain model call, no instructions, no host tool
- `await input(prompt)` — ask the user
- `quit()` — end the run

`globalThis` inside a cell is the session, not the runtime global. `let`/`const`/`function`
stay inside the cell; assignments persist across cells.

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
globalThis.test = () => bash('npm test')
globalThis.todo = () => read('TODO.md')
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

## Development

```bash
npm install
npm test          # bun test packages
npm run typecheck
npm run build
npm run dev       # run the CLI from source with Bun
```

## Releasing

The workflow `.github/workflows/release.yml` runs on every `v*` tag. It typechecks,
tests, builds, packs both packages, writes `SHA256SUMS` and install notes, then uploads
them to a GitHub Release. There is no npm publish step.

1. Bump `version` in **both** `packages/core/package.json` and `packages/cli/package.json`.
2. Commit, then tag and push:

```bash
git tag v0.1.0
git push origin v0.1.0
```

Dry-run the packing locally (no upload):

```bash
node scripts/release.mjs v0.1.0   # writes release/
```

The tag must match both package versions; the script stops otherwise.

## License

MIT. See `NOTICE` for the Fibona and pi attributions.
