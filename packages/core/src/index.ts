/**
 * @oh-my-fibona/core — Fibona's cell loop on pi-ai.
 *
 * The public surface is deliberately small:
 *
 *   const env = new SessionEnv({ stdout, stderr, readInput })
 *   const mind = new Mind({ models, model, instructions: INSTRUCTIONS })
 *   const agent = new Agent(mind, { tools, log })
 *   await agent.run(buildBootstrap(projectCode), { env, observer })
 *
 * `env` and the model client are injected, so the core runs in a terminal app,
 * a test with a faux provider, or another host without changes.
 */

export { Agent, Memory, Slot } from './core/agent.js'
export type { AgentOptions, RunEvent, RunOptions } from './core/agent.js'
export { SessionEnv, Quit, STOPPED } from './core/env.js'
export type { ReadInput, SessionEnvOptions, Write } from './core/env.js'
export { Mind, SET_NEXT_CELL, REASONING_EFFORTS, assistantText, reasoningEffortFor } from './core/mind.js'
export type { CompatResponse, MindOptions, ReasoningEffort, WakeHost } from './core/mind.js'
export { BOOTSTRAP, CONTEXT, INSTRUCTIONS, START, STOP, buildBootstrap } from './core/instructions.js'
export { toMessages } from './core/messages.js'
export type { CellRecord, CellResult, LogSink, Logger, ModelObserver, Signal, Submit } from './core/types.js'
export { formatError, formatValue, isFatalModelError, runLogger, uuid } from './core/utils.js'
export { createTools } from './tools/index.js'
export type { BashResult, ListEntry, ToolOptions } from './tools/index.js'
