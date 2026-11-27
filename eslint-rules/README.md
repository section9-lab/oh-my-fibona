# Project lint rules

Local ESLint rules for this repository. They are plain ESM modules; no build step.

## Add a rule

1. Create `eslint-rules/no-something.mjs` with the standard `{ meta, create }` shape.
2. Import it in `eslint-rules/index.mjs` and add it to `rules`.
3. Enable it in `eslint.config.mjs` under `plugins: { fibona }`:

```js
'fibona/no-something': 'error'
```

4. Run `npm run lint`.

## Existing rules

- `fibona/no-double-assertion` — bans `as unknown as T` / `as any as T`.
- `fibona/no-process-exit` — only `cli.ts` and the TUI dispose path may exit.

Prefer a local rule over prose in `AGENTS.md` when the same mistake keeps coming back.
