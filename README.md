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

REACT LOOP · UNROLLED INTO THREE STEPS

```mermaid
flowchart TD
    A([user task]) --> B["messages = user_task"]
    B --> C[LLM call]
    C --> D{tool call?}
    D -- no --> E[print response]
    E --> F([done])
    D -- yes --> G[execute tool]
    G --> H[append response + result to messages]
    H --> C
```

```python
messages = [user_task]
while True:
    response = llm(messages)
    tool_call = response.tool_call
    if tool_call is None:
        print(response.text)  # Agent response
        break
    result = execute_tool(tool_call)
    messages += [response, result]
```

CALL_ME + SET_NEXT_CODE · PYTHON PSEUDOCODE

```mermaid
flowchart TD
    A([bootstrap]) --> B["run cell with next_code"]
    B --> C{cell calls call_me?}
    C -- no --> Z([stop])
    C -- yes --> D["LLM calls set_next_code"]
    D --> E["next_code = submitted code"]
    E --> B
```

```python
@host_tool
def set_next_code(code):
    global next_code
    if next_code is not None:
        raise RuntimeError("Next step already scheduled.")
    next_code = code
    return "Next step scheduled."

def call_me(messages, *args, **kwargs):
    system_prompt = """You are Fibona Agent.
...
Write Python code for your next step.
Use set_next_code exactly once per step to schedule it.
It runs after the current step finishes, in the same Python session.
Call call_me from your code to notify yourself and generate a subsequent step.
...
"""
    return llm(
        messages, *args,
        system_prompt=system_prompt,
        tools=[set_next_code], **kwargs,
    )

# Bootstrap code: everything starts from here
next_code = "call_me([user_task])"
while True:
    code, next_code = next_code, None
    run_cell(code)
```

## Install

node:
```bash
npm install -g https://github.com/section9-lab/oh-my-fibona/releases/latest/download/oh-my-fibona.tgz
```
bun:
```bash
bun add -g https://github.com/section9-lab/oh-my-fibona/releases/latest/download/oh-my-fibona.tgz
```

From source:
```bash
npm install
npm run build
npm link -w oh-my-fibona     # puts `fibona` and `omf` on PATH
```

Run it in a project directory:

```bash
$ cd /path/to/project
$ omf
```

Fibona also reads `~/.fibona/auth.json` (same shape as pi's), and **reuses
`~/.pi/agent/auth.json` read-only** when it exists, so an existing pi install works
without copying secrets:

```bash
fibona auth          # what is configured
fibona models        # what this machine can use
fibona -m openai-codex/gpt-6-astra
```

## Use

```bash
 █    ▄▄██▄▄      ███████╗██╗██████╗  ██████╗ ███╗   ██╗ █████╗
██  ▄█▀▀  ▀██     ██╔════╝██║██╔══██╗██╔═══██╗████╗  ██║██╔══██╗
██  ██  ▄▄  ██    █████╗  ██║██████╔╝██║   ██║██╔██╗ ██║███████║
██  ▀█▄▄██  ██    ██╔══╝  ██║██╔══██╗██║   ██║██║╚██╗██║██╔══██║
▀█▄   ▀▀▀   ██    ██║     ██║██████╔╝╚██████╔╝██║ ╚████║██║  ██║
 ▀█▄▄     ▄██     ╚═╝     ╚═╝╚═════╝  ╚═════╝ ╚═╝  ╚═══╝╚═╝  ╚═╝AGENT
   ▀▀█████▀
 v0.0.6  the model writes the next cell of the program it runs      
· model openai-codex/gpt-5.6-luna · reasoning medium
 up to date · v0.0.6                                                
· /Users/jack
· Ctrl+C stop · Ctrl+D exit · Ctrl+O expand cells · / commands · @ files
❯ hi
● session bootstrap cell
● cell 1 Acknowledge the user’s greeting and ask for the concise final response. 7.872s
 │ task_state.completed = ['Acknowledged the user’s greeting.']
 │ task_state.pending = []
 │ const r = await call_me([...build_context(), { role: 'user', content: 'The user said hi. Decide the concise final response and whether any further work is needed.' }])
 │ print(r.output_text)
   Hi!

 fibona · gpt-5.6-luna · medium · 23 cells · 280097 tok · $0.0666
 ready · /help
──────────────────────────────────────────────────────────────────────
 /quit
──────────────────────────────────────────────────────────────────────
```


## Benchmark

- Model: `opencode-go/deepseek-v4.1-flash`, thinking `low`
- 16 tasks (8 JavaScript + 8 Python), 1 run each
- 48 agent runs, total wall clock 41m14s
- Full report: `benchmark/results/full-deepseek-low-3agents/summary.md` (generated locally; `benchmark/results/` is gitignored)

| Agent | Success | Median time | Total time | Time vs Pi | Median model round-trips |
| --- | ---: | ---: | ---: | ---: | ---: |
| Pi | 16/16 (100%) | 13.2s | 225.6s | 1.00x | 4 |
| mini-swe-agent | 16/16 (100%) | 20.6s | 367.5s | 1.56x | 3 |
| Fibona | 16/16 (100%)¹ | 1m44s | 1,876.1s | 7.9x | 21 |

| Agent | Input tokens | Output tokens | Cache read | Total tokens | Total cost | Cost vs Pi | Median cost |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Pi | 69,830 | 9,222 | 139,008 | 218,060 | $0.0164 | 1.00x | $0.0010 |
| mini-swe-agent | 81,063 | 20,133 | 87,424 | 188,620 | $0.0245 | 1.49x | $0.0015 |
| Fibona | 689,993 | 154,975 | 1,574,272 | 2,419,240 | $0.2012 | 12.25x | $0.0112 |

¹ Fibona's `js-meetup` hit the 300s timeout after its tests had already passed;
the run is counted as a pass and flagged `timeout_passed` in the result JSON.
Cache-write tokens were 0 for all three agents. Costs are OpenCode list prices,
not an invoice. These are single-run numbers, not a statistical claim.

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

- **Biome** formats and runs fast syntax-level lint rules (`biome.json`).
- **ESLint + typescript-eslint** runs type-aware rules and the project's own rules
  (`eslint.config.mjs`, `eslint-rules/`).

```bash
npm run lint       # biome check . && eslint .
npm run lint:fix   # apply both fixers
npm run format     # biome format --write .
npm run ci         # typecheck + lint + test + build
```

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
git tag v0.0.9
git push origin v0.0.9
```

## License

MIT. See `NOTICE` for the Fibona and pi attributions.
