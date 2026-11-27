# @oh-my-fibona/core

Fibona's cell loop, ported to TypeScript and pi-ai.

```ts
import { Agent, Mind, SessionEnv, INSTRUCTIONS, buildBootstrap, createTools } from '@oh-my-fibona/core'
```

The model writes the next cell; the cell decides when to wake it. The host only executes
cells, records history, and repairs failures. See `docs/design.md` in the repository.

MIT. The loop is a port of FibonaAI/fibona-agent's JavaScript core.
