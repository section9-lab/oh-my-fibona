# Pi vs Fibona vs mini-swe-agent benchmark

A small, reproducible benchmark for three coding agents:

- **Pi Coding Agent** (`pi --print --mode json`)
- **Fibona** (`fibona --print`)
- **mini-swe-agent** (`mini`, bash-only local agent)

It answers three questions on the same tasks and the same model:

1. **Success** — did the exercise test suite pass?
2. **Efficiency** — how long did it take, and how many model/tool steps did it use?
3. **Token cost** — how many input/output tokens and dollars did it spend?

The harness is one dependency-free Node script. It shells out to the three agents. It copies a pristine workspace per
run, invokes the agent, restores the tests, grades them, and writes JSON plus a
Markdown report.

## Dataset

The fixture set is a **16-exercise subset of the Aider polyglot benchmark**, which
is itself a curated extract of Exercism exercises:

- Source: <https://github.com/Aider-AI/polyglot-benchmark>
- Pinned commit: `7e0611e77b54e2dea774cdc0aa00cf9f7ed6144f`
- License: Exercism exercises, MIT. Each JavaScript fixture keeps its original
  `LICENSE`; Python fixtures are covered by `fixtures/LICENSE-EXERCISM`. Every
  fixture has an `ATTRIBUTION.json`.
- Languages: 8 JavaScript + 8 Python.
- Difficulty: 5 easy, 10 medium, 1 hard.
- Size: 16 tasks, under the 20-task cap.

Why this dataset instead of SWE-bench:

- **Self-contained.** Each task is one starter file plus one test file. No Docker,
  database, service, or repository snapshot is needed.
- **Objective grading.** The exercise ships its own tests. A pass is `exit 0`, not
  a model judge.
- **Fast enough to repeat.** Most runs finish in under two minutes.
- **Language coverage.** JavaScript uses Bun's built-in test runner; Python uses
  `unittest` from the standard library. No per-task `npm install` or `pip install`.

Larger public alternatives, if you later want a harder benchmark:

- SWE-bench Verified (500 real GitHub issues, Docker-based, slow).
- SWE-bench Lite (300 issues, Docker-based).
- Terminal-Bench (terminal tasks; closer to end-to-end agent work).
- Full Aider polyglot (225 exercises; this harness can vendor more).

### What was changed when vendoring

- JavaScript tests use `xtest` for most cases. The fixture activates every case
  (`xtest` → `test`) so the agent sees and runs the full suite.
- Reference solutions (`.meta/proof.ci.js`, `.meta/example.py`) were removed.
- JavaScript `package.json` files were reduced to a private package with
  `"test": "bun test"`; no dependencies are installed per task.
- Starter files are unchanged from Exercism.

## Run it

Requirements:

- Node >= 22.19.
- `bun` on `PATH` (grades JavaScript tasks).
- `python3` on `PATH` (grades Python tasks).
- A `pi` binary and a `fibona` binary.
- `mini` from `mini-swe-agent` (this repo tested 2.4.6):

```bash
uv tool install mini-swe-agent
export PATH="$HOME/.local/bin:$PATH"
```

- One model all three agents can call.

```bash
# list the 16 tasks
node benchmark/run.mjs --list

# full benchmark, one run per task, all three agents
node benchmark/run.mjs --model openai-codex/gpt-5.6-luna --thinking medium

# only mini-swe-agent
node benchmark/run.mjs --model openai-codex/gpt-5.6-luna --agents mini

# a 4-task smoke run
node benchmark/run.mjs \
  --model openai-codex/gpt-5.6-luna \
  --thinking low \
  --tasks js-triangle,py-proverb,js-pig-latin,py-pig-latin \
  --keep

# repeat each task 3 times
node benchmark/run.mjs --model openai-codex/gpt-5.6-luna --runs 3
```

`--model` (or `BENCH_MODEL`) is required. The harness deliberately has no default:
it is too easy to compare two agents on different models by accident.

Binary discovery:

- Pi: `--pi`, then `PI_BIN`, then `pi` on `PATH`, then
  `~/.pi/agent/npm/node_modules/.bin/pi`.
- Fibona: `--fibona`, then `FIBONA_BIN`, then `fibona`/`omf` on `PATH`, then the
  repository's `packages/cli/dist/cli.js` via Node.
- mini-swe-agent: `--mini`, then `MINI_BIN`, then `mini`/`mini-swe-agent` on
  `PATH`, then `~/.local/bin/mini`.

Useful flags:

- `--thinking <level>` — `off|minimal|low|medium|high|xhigh|max` (default `medium`).
- `--tasks <ids>` — comma-separated task ids.
- `--agents pi|fibona|mini|pi,fibona,mini`.
- `--runs <n>` — repetitions per task per agent.
- `--timeout <seconds>` — per-agent wall-clock limit (default 600).
- `--out <dir>` — output directory.
- `--keep` — keep each run's workspace for inspection.
- `--list` — print task ids and exit.

Results go to `benchmark/results/<timestamp>/` (gitignored):

- `summary.md` — human-readable report.
- `summary.json` — aggregates.
- `runs.json` — every run, metrics, test output tail, and log paths.
- `logs/` — agent stdout/stderr, Pi JSON events, and Fibona session JSONL.
- `workspaces/` — only with `--keep`.

## What is measured

Per run:

- **status** — `pass`, `fail`, `timeout`, or `error`.
- **duration_ms** — wall time from spawning the agent to its exit, including
  startup and tool time.
- **usage.input / output** — sum of provider-reported tokens.
- **usage.cache_read / cache_write** — provider-reported cache tokens. Pi reports
  them in its JSON event stream. Fibona's compact `usage` record omits them, so
  the harness reads the detailed `model_response` log inside the session JSONL.
- **usage.total_tokens** — input + output + cache-read + cache-write, as reported
  by pi-ai.
- **usage.cost_usd** — pi-ai's model-catalog cost, summed per response.
- **activity.model_calls** — Pi assistant messages; Fibona `call_me` rounds.
- **activity.turns** — Pi assistant turns.
- **activity.cells** — Fibona executed cells, including repair cells.
- **activity.tool_calls** — Pi `tool_execution_start` events, Fibona host tools
  (0 in the current core), and mini-swe-agent bash actions.
- **activity.cells** — Fibona executed cells, including repair cells. Pi and mini
  do not have cells; compare model round-trips and tool calls for them.
- **tests** — passed/failed/total from the exercise suite.

Aggregates:

- Success rate over all runs.
- Median duration, tokens, cost, and model round-trips **over successful runs**.
  Failed runs usually stop early and would make time/token numbers look better.
- Total cost and tokens over all runs.
- Paired outcomes: both pass, Pi only, Fibona only, both fail.

## Fairness controls

- Same model and thinking level for both agents.
- Fresh copy of the fixture for every run; no state leaks between runs or agents.
- Same prompt and test command.
- Agent order alternates by task/run to spread prompt-cache and provider-load bias.
- Tests and `package.json` are restored from the fixture before grading. Editing
  tests cannot turn a failure into a pass, and helper files are still allowed.
- `.fibona/`, `.pi/`, `node_modules/`, `__pycache__/`, and `.git/` are excluded
  from grading.
- Pi runs with user extensions, skills, MCP servers, context files, and sessions
  disabled. Fibona runs in print mode with its own built-in instructions and no
  project bootstrap file.
- Each task runs sequentially. Parallelism would make wall times noisy.

## Known limits

- **Visible tests.** All test cases are visible to both agents. This measures
  implementation, not hidden-test generalization.
- **Different system prompts and tool surfaces.** Pi has built-in read/bash/edit/
  write tools. mini-swe-agent is bash-only. Fibona cells import Node modules
  themselves. That difference is part of the product comparison, not a harness
  setting.
- **Token accounting is provider-reported.** Both agents now get input, output,
  cache-read, and cache-write from pi-ai. If a provider omits a cache field, it is
  recorded as 0 rather than estimated.
- **Provider compatibility.** Pi and Fibona use pi-ai; mini-swe-agent uses
  LiteLLM. For `opencode-go` the harness maps `opencode-go/<model>` to
  `openai/<model>`, sets `OPENAI_API_BASE`, and adds the required
  `x-opencode-session` header. Other providers need their own LiteLLM env vars.
  Pick a model all three agents can call **before** a long run.
- **One task, one sample.** With `--runs 1`, a single flaky run can move the
  success rate. Use `--runs 3` for decisions; use `--keep` and inspect logs for
  surprising failures.
- **Cost is catalog cost.** It is not your invoice. Provider discounts, cached
  input pricing, and plan quotas are not modeled.

## Expected cost and time

The first full three-agent `deepseek-v4.1-flash` / low-thinking run was 48 agent
runs in about 41 minutes, costing roughly $0.24 total: Pi $0.016, mini $0.025,
Fibona $0.201. Other models and thinking levels will differ.
The harness prints per-run cost and writes totals, so run a 2–4 task smoke test
first.

## Adding tasks

1. Pick an Exercism exercise or a self-contained task with tests.
2. Copy the starter, test, `.docs/instructions.md`, and attribution into
   `benchmark/fixtures/<id>/`.
3. Remove any reference solution.
4. Add an entry to `benchmark/tasks.json`:

```json
{
  "id": "py-example",
  "title": "Example",
  "language": "python",
  "difficulty": "easy",
  "editable": ["example.py"],
  "test_files": ["example_test.py"],
  "test": ["python3", "-m", "unittest", "-v", "example_test"],
  "test_command_label": "python3 -m unittest -v example_test",
  "workspace": "fixtures/py-example",
  "source_path": "python/exercises/practice/example"
}
```

Keep `test` as an argv array, not a shell string. The harness spawns it directly.
For JavaScript, use `"test": ["bun", "test"]` and list the `.spec.js` file in
`test_files`.

## Files

- `benchmark/run.mjs` — harness for Pi, Fibona, and mini-swe-agent.
- `benchmark/tasks.json` — task manifest and dataset pin.
- `benchmark/fixtures/` — 16 pristine workspaces.
- `benchmark/results/` — generated reports (gitignored).
