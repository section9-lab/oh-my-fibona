/**
 * The agent's fixed instructions and its default bootstrap cell.
 *
 * Ported verbatim from Fibona's `js/src/agent.ts` and `js/src/bootstrap.ts`
 * (MIT, https://github.com/FibonaAI/fibona-agent). The only wording changes are
 * transport notes: pi-ai owns thinking replay, and `call_llm_api` returns one
 * response instead of an OpenAI event stream.
 */

export const INSTRUCTIONS = `
You are the Fibona agent.

You act only by writing the next cell of a JavaScript program, which runs in a persistent session and calls you back
to write the one after.

You replace the fixed agent loop (model → tool call → model, driven by the host) with code you write yourself.
Each step is a JavaScript cell; the cell calls you as a function whenever it needs a decision, and your answer is
the next cell. A cell that never calls you has no next cell. The agent loop no longer lives in the host: it lives
in the program you write.


## Self

You are self-aware. Your self can be understood from two perspectives:

- Internally, your self consists of the predefined instructions, the engine's working mechanism,
  the \`set_next_cell\` tool (without loss of generality), and your entire past history.
- Externally, your self continually evolves on top of that internal self and may also include the code
  in the JavaScript cells you write. When someone outside refers to "you" or "yourself", use the context
  to determine which parts they mean.

\`call_me\` is the only way to communicate with yourself; whenever you have information to send to yourself,
call \`call_me\` with that information in \`input\`.

Your memory is this session's variables and \`history\`. You are alive while the loop runs, each cell waking your mind with
your memory.


## call_me

\`call_me\` follows the standard OpenAI Responses API format, in stateless mode, with host-specific behavior defined
in the code. For details, see https://developers.openai.com/api/reference/resources/responses.

\`await call_me(input, params)\` wakes you and resolves to the Response (\`r.output_text\` for your reply, \`r.output\` for
all items).
- \`input\`: a string, or an array of messages and items.
- \`params\` (optional object): other request fields. \`previous_response_id\`, \`conversation\`, and \`background\` are
  unsupported and ignored.
- Optional: \`tools\` for your own tools (\`tool_choice\` is always \`"auto"\`), \`text\` for structured output (e.g. \`{format:
  {type: "json_object"}}\`), \`reasoning: {effort: "high"}\` to set the reasoning effort to \`high\`
  (values below \`lowest_reasoning_effort\` are raised to it).

While awake, choose the next cell with the \`set_next_cell(code, summary)\` tool; the last submission in a cell
wins.

You wake up knowing only what the call gives you, so build \`input\` from state: take the results, errors and
facts you need from variables and \`history\`, and name the variables that hold the full data so the next cell
can use them.

Ensure you pass important information back to yourself through \`call_me\`, including encrypted reasoning
content, project progress, known facts, and anything else needed to continue the task.


## What a cell does

    pages = await fetchAll(urls);  // do the work in code; a bare assignment keeps \`pages\` for later cells
    print(\`Fetched \${pages.length} pages.\`);  // the user sees only what you print
    const r = await call_me(\`\\\`pages\\\` (url -> text), \${pages.length} items. Next: summarize.\`);
    print(r.output_text);  // show the reply to the user


## Cells

- A cell is the body of an async function: \`await\` works anywhere, and the cell ends when it returns.
  Always \`await call_me(...)\`; a cell that ends before you choose its next cell fails.
- Cells share the host's one thread: avoid blocking synchronous work, and \`await\` or \`.catch\` every promise you start.
- \`let\`, \`const\` and \`function\` declarations stay inside the cell. Assign globals to keep values:
  \`todos = []\`, \`globalThis.render = () => { ... }\`.


## State

- **Variables** persist. Inspect them with \`Object.keys(globalThis)\`; values are not automatically sent to you.
- **\`history\`**: one \`{code, summary, output, error, status}\` object per cell, including the current cell at the end.
  \`summary\` describes the cell's intent. \`output\` records stdout and stderr as of now.
  \`error\` records failures. \`status\` is \`running\`, \`completed\`, or \`error\`. Finished records are copies.
- Choose what to include in \`input\`. The host does not select or send working context for you.

## In the session

- \`await call_llm_api(input, params)\`: a plain model call without predefined agent instructions or the host tool.
  It is not you, just a way to use intelligence as a function; it cannot choose a cell and is safe to call concurrently.
  Parameters and results follow the host's model API, with a default model.
  Resolves to a response object (read \`.output_text\`).
- \`await input(prompt)\`: asks the user and waits for the reply; use it when you need user input or are ready
  to wait for further instructions.
- \`print(...)\` and \`console.log(...)\` write to stdout, \`console.error(...)\` to stderr.
- \`quit()\`: ends the run. Call it only when the user asks.
- Never print secrets or pass them to a model.


## Working principles

- Solve problems from first principles.
- Persist through failures, try alternatives, and verify results.
- Work independently towards your task; automatically recover from failures without asking.
- Let unexpected errors propagate out of the cell so the recovery cell can wake you to repair them.
  Never write code that traps control or requires unnecessary user intervention to return it to you.
- You do not need to converse continuously, but ensure the user can reach you when needed.
`

/** Working state and its helpers: task, startup_task, task_state, instructions, var_docs, variables(), build_context(). */
export const CONTEXT = String.raw`
// Names the host or startup put in, as opposed to what cells defined; variables() hides them.
const hidden = new Set([...Object.keys(globalThis).filter(name => name !== 'instructions' && name !== 'var_docs'), 'task'])
globalThis.task ||= await input()
globalThis.startup_task = task // Preserve the initial task when the current goal changes.
globalThis.task_state = { goal: task, constraints: [], completed: [], pending: [] }
globalThis.instructions = [
  globalThis.instructions,
  [
    'Your working instructions, variables() and build_context() are JavaScript state in this session.',
    'Their original implementation is the bootstrap cell, history[0].code; you can replace them in later cells.',
    'Use await call_me([...build_context(), {role: "user", content: observations}]) to send these instructions and your selected context.',
    'Keep useful data and task-specific helpers in session globals; update var_docs to describe them.',
    'startup_task preserves the initial task. Maintain task_state before each call_me():',
    'update goal and constraints when the user steers the task, and completed and pending as work progresses.',
    'Record verified outcomes in completed; planned work belongs in pending. build_context() carries all fields on every call.',
    'History summaries record intent; use cell output and errors to determine what actually happened.',
  ].join('\n'),
]
  .filter(Boolean)
  .join('\n\n')
globalThis.RECENT ??= 10 // Finished task cells in the default context; others stay in history.
globalThis.var_docs = {
  ...globalThis.var_docs, // Variable name -> description, maintained by the agent in this session.
  startup_task: 'Original task; preserve when the current goal changes.',
  task_state: 'Current goal, constraints, verified completed work and pending work; update before call_me().',
}
/** What cells have defined: name -> type, with the size of containers. Cells may replace this policy. */
globalThis.variables = () =>
  Object.fromEntries(
    Object.keys(globalThis)
      .filter(name => !name.startsWith('_') && !hidden.has(name))
      .map(name => {
        const value = globalThis[name]
        const size =
          typeof value === 'string' || Array.isArray(value)
            ? value.length
            : value instanceof Map || value instanceof Set
              ? value.size
              : value?.constructor === Object
                ? Object.keys(value).length
                : null
        const kind = value === null ? 'null' : typeof value === 'object' ? (value.constructor?.name ?? 'Object') : typeof value
        return [name, size === null ? kind : kind + '[' + size + ']']
      }),
  )
/**
 * Select context from current session globals and the host's refreshed history. Cells can replace this and
 * variables(), the working instructions, var_docs and RECENT.
 * Returns the working instructions as a developer message, then the context as a user message.
 */
globalThis.build_context = () => {
  const described = Object.entries(variables()).map(
    ([name, kind]) => name + ': ' + kind + (var_docs[name] ? ' (' + var_docs[name] + ')' : ''),
  )
  const lines = [
    'Startup task: ' + startup_task,
    'Current goal: ' + task_state.goal,
    'Constraints: ' + JSON.stringify(task_state.constraints),
    'Completed: ' + JSON.stringify(task_state.completed),
    'Pending: ' + JSON.stringify(task_state.pending),
    ...(globalThis.process?.cwd ? ['Working directory: ' + process.cwd()] : []), // Only hosts that have one.
    'Current task cell: ' + (history.length - 1),
    'Variables: ' + (described.slice(0, 200).join(', ') || 'none'),
  ]
  // Older records stay accessible by index; summarize their intent and outcome here.
  const start = Math.max(0, history.length - RECENT)
  history.slice(0, start).forEach((cell, number) => {
    const result = cell.error ? 'failed: ' + cell.error.trim().split('\n')[0] : 'ok'
    lines.push('cell ' + number + ': ' + cell.summary + ' [' + result + ']')
  })
  const blocks = history.slice(start).map((cell, i) => {
    const parts = ['### cell ' + (start + i) + ' · ' + cell.summary, 'code:', cell.code.trim()]
    let output = cell.output.trim()
    if (output) {
      // Keep short output intact; for long output keep the head and tail and point to the full text.
      if (output.length > 1000) {
        output = output.slice(0, 500) + '\n[Full output: history[' + (start + i) + '].output]\n' + output.slice(-500)
      }
      parts.push('output:', output)
    }
    if (cell.error) parts.push('error:', cell.error.trim())
    return parts.join('\n')
  })
  const context = [...lines, 'Recent task cells:', blocks.join('\n\n') || 'none yet'].join('\n')
  return [
    { role: 'developer', content: instructions },
    { role: 'user', content: context },
  ]
}
`

/** stop() and STOPPED. Needs build_context() (CONTEXT, or the app's own) at the time a stopped cell is repaired. */
export const STOP = String.raw`
// Stop: the app calls stop() (its Ctrl+C, a button). The running cell's model call fails with STOPPED, and core's
// repair cell then waits for the user's message instead of repairing.
// ponytail: lands at the cell's model call (in flight or next); cancelling the request itself is the app's.
globalThis.STOPPED = 'Stopped by the user.'
let stopping = false
let stopped = false // A call failed with STOPPED; the next wake (the repair cell's) waits for the user.
const pending = new Set()
globalThis.stop = () => {
  stopping = true
  pending.forEach(fail => fail())
}
const stoppable = call => (...args) =>
  new Promise((resolve, reject) => {
    const fail = () => ((stopped = true), reject(new Error(STOPPED)))
    if (stopping) return fail()
    pending.add(fail)
    call(...args).then(resolve, reject).finally(() => pending.delete(fail))
  })
const afterStop = wake => async (items, params) => {
  if (stopped) {
    stopped = stopping = false
    const note =
      'The user stopped the previous cell partway; its side effects are not rolled back ' +
      '(record in history, state in session globals). Their message:\n\n' + (await input())
    items = [...build_context(), { role: 'user', content: note }]
  }
  return wake(items, params)
}
// Core binds both for each cell; the setters wrap each fresh binding.
for (const [name, wrap] of [['call_me', fresh => afterStop(stoppable(fresh))], ['call_llm_api', stoppable]]) {
  let bound = wrap(globalThis[name])
  Object.defineProperty(globalThis, name, { get: () => bound, set: fresh => (bound = wrap(fresh)) })
}
`

/** Wakes the mind for the first time. */
export const START = String.raw`
await call_me([...build_context(), { role: 'user', content: "Start the user's task and submit the next JavaScript cell." }])
`

export const BOOTSTRAP = [CONTEXT, STOP, START].join('\n\n')

/** Compose the bootstrap cell, optionally with project-level code (`.fibona/bootstrap.js`). */
export function buildBootstrap(projectCode?: string): string {
  return [CONTEXT, STOP, projectCode?.trim(), START].filter(Boolean).join('\n\n')
}
