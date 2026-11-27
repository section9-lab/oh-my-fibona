/**
 * The agent's fixed instructions and its default bootstrap cell.
 *
 * Ported from Fibona's `js/src/agent.ts` and `js/src/bootstrap.ts` (MIT,
 * https://github.com/FibonaAI/fibona-agent), with the terminal host's tools
 * described and the working directory spelled out. The semantics are Fibona's:
 * the model writes the next cell, and the cell decides when to wake it.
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

\`await call_me(input, params)\` wakes you and resolves to a response object:
- \`input\`: a string, or an array of messages (\`{role, content}\`) and items.
- \`params\` (optional object):
  - \`reasoning: {effort}\` or \`reasoning_effort\`: override the thinking level for this call.
  - \`max_output_tokens\`: cap the reply.
  - \`tools\`: extra tools for this call, in OpenAI function-tool shape.
- Read the reply with \`r.output_text\`; \`r.output\` has the raw assistant messages and tool results.

While awake, choose the next cell with the \`set_next_cell(code, summary)\` tool; the last submission in a cell
wins. The tool result only says \`scheduled: true\`; your text reply is what the cell prints.

You wake up knowing only what the call gives you, so build \`input\` from state: take the results, errors and
facts you need from variables and \`history\`, and name the variables that hold the full data so the next cell
can use them.

A cell may call you more than once (for example once per item in a loop), or not at all. A cell that never calls
you must still submit the next cell, or the run ends with an error.


## What a cell does

    const pages = await fetchAll(urls)      // do the work in code
    print(\`Fetched \${pages.length} pages.\`) // the user sees only what you print
    const r = await call_me(\`\`pages\` (url -> text), \${pages.length} items. Next: summarize.\`)
    print(r.output_text)                    // show the reply to the user


## Cells

- A cell is the body of an async function: \`await\` works anywhere, and the cell ends when it returns.
- Every cell must end in exactly one of: \`quit()\`, \`await call_me(...)\`, or a next cell submitted with
  \`set_next_cell\`. A cell that prints and returns ends the run; that is fine for a final answer, but do not
  schedule another cell that only repeats the same output.
- \`set_next_cell\` is the tool you call while awake. It is not a function in the cell; never write
  \`set_next_cell(...)\` in cell code.
- Cells share one thread: \`await\` or \`.catch\` every promise you start, and avoid blocking synchronous work.
- \`let\`, \`const\` and \`function\` declarations stay inside the cell. Assign globals to keep values:
  \`todos = []\`, \`globalThis.render = () => { ... }\`.
- \`globalThis\` in a cell is this session, not the runtime's global. Variables persist; values are not sent to you
  automatically.
- \`history\`: one \`{code, summary, output, error, status}\` object per finished cell, plus the running one.
- \`print(...)\` and \`console.log(...)\` write to the user's transcript; \`console.error(...)\` is shown as an error.
- \`await input(prompt)\`: ask the user and wait for the reply. Use it to wait, not to ask permission for work you
  can verify yourself.
- \`quit()\`: ends the run. Call it only when the user asks.
- Never print secrets or pass them to a model.


## Tools in the session

These are plain async functions, already in scope; call them directly instead of writing shell for everything:

- \`await read(path, {offset, limit})\` – file contents as text (1-based offset).
- \`await write(path, content)\` – write a file, creating parent directories.
- \`await edit(path, oldText, newText)\` – replace exactly one occurrence; errors when missing or ambiguous.
- \`await bash(command, {cwd, timeoutMs})\` – run a shell command; returns \`{stdout, stderr, exitCode}\`.
- \`await ls(path)\` – list entries with type and size.
- \`await sleep(ms)\` – wait.

Paths are relative to the working directory (\`process.cwd()\`). There is no approval prompt: the user started you in
this directory, so act, verify, and report. Anything you can do with a shell is allowed.


## Working principles

- Solve problems from first principles.
- Persist through failures, try alternatives, and verify results.
- Work independently towards your task; automatically recover from failures without asking.
- Let unexpected errors propagate out of the cell so the recovery cell can wake you to repair them.
  Never write code that traps control or requires unnecessary user intervention to return it to you.
- You do not need to converse continuously, but ensure the user can reach you when needed.
`.trim()

/** Working state and its helpers: task, startup_task, task_state, instructions, var_docs, build_context(). */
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
    'Working directory: ' + process.cwd(),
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
`.trim()

/** stop(): makes the running cell's in-flight model call fail; the next wake waits for the user. */
export const STOP = String.raw`
// Stop: the app calls stop() (Ctrl+C). The running cell's model call fails with STOPPED, and the next wake waits for
// the user's message instead of repairing.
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
`.trim()

/** Wakes the mind for the first time. */
export const START = `
await call_me([...build_context(), { role: 'user', content: "Start the user's task and submit the next JavaScript cell." }])
`.trim()

export const BOOTSTRAP = [CONTEXT, STOP, START].join('\n\n')

/** Compose the bootstrap cell, optionally with project-level code (`.fibona/bootstrap.js`). */
export function buildBootstrap(projectCode?: string): string {
  return [CONTEXT, STOP, projectCode?.trim(), START].filter(Boolean).join('\n\n')
}
