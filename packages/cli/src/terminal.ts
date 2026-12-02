/**
 * The terminal host's addition to the core instructions.
 *
 * The core stays runtime-neutral, as upstream Fibona's does. The CLI knows it
 * runs on Node or Bun and owns the workspace module loader, so it describes
 * only that: where packages resolve from and which two calls load them.
 */

import { INSTRUCTIONS } from '@oh-my-fibona/core'

export const TERMINAL = `
## Terminal host

You run in the \`fibona\` CLI on Node or Bun, in the user's working directory.

- \`require(specifier)\` loads CommonJS, JSON and Node builtins from the working directory.
- \`await importModule(specifier)\` loads ESM and packages from the working directory.
- Install packages in the working directory first; resolution never comes from the CLI bundle.
- Static \`import\`, \`export\` and \`import.meta\` are invalid inside a cell.
- In \`--print\` mode, \`HEADLESS\` is true; do not call \`input()\`.
`.trim()

export const TERMINAL_INSTRUCTIONS = `${INSTRUCTIONS}\n\n\n${TERMINAL}`
