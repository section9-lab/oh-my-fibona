# Contributing

This file is the developer entry point for `oh-my-fibona`: local setup, tests,
lint, code standards, versioning, and releases. The top-level `README.md` stays
user-facing.

## Requirements

- Node >= 22.19
- Bun >= 1.2
- Git

CI runs on Ubuntu. The CLI itself uses `pi-tui` and is tested on macOS and Linux.

## Setup

```bash
npm install        # installs dependencies and git hooks
npm run dev        # run the CLI from source with Bun
npm run build      # build core, then the CLI bundle
```

`npm run hooks` reinstalls the lefthook hooks. They are also installed by
`npm install` through the `prepare` script.

## Checks

Run these before opening a PR or pushing a release tag:

```bash
npm test           # bun test packages
npm run typecheck
npm run lint       # biome check . && eslint .
npm run lint:fix   # apply both fixers
npm run format     # biome format --write .
npm run ci         # typecheck + lint + test + build
```

The benchmark is optional:

```bash
npm run bench -- --list
npm run bench -- --model <provider/model> --thinking low
```

See `benchmark/README.md` for the dataset and fairness rules.

## Code standards

- **TypeScript strict.** No `any`, no implicit types, no magic numbers where a
  named constant or design token fits.
- **No double assertions.** `as unknown as T` and `as any as T` are banned by
  `fibona/no-double-assertion`.
- **No floating promises.** `await` or explicitly `void` a promise; the ESLint
  rule is enabled.
- **No `process.exit` outside the CLI boundary.** The only allowed places are
  `packages/cli/src/cli.ts`, the TUI dispose path, and `scripts/`.
- **Biome formats and does syntax-level lint.** ESLint + typescript-eslint does
  the type-aware checks and the project's own rules. Config files:
  `biome.json`, `eslint.config.mjs`.
- **Prefer a lint rule over prose.** If the same mistake keeps coming back, add a
  rule in `eslint-rules/` and register it in `eslint.config.mjs`. See
  `eslint-rules/README.md`.
- **Keep dependencies small.** A new dependency needs a concrete benefit and no
  duplicate of an existing one.
- **Tests are Bun tests.** Put them under `packages/*/test/` as `*.test.ts`. Unit
  tests should not need network access.
- **Commit messages.** Use an imperative prefix such as `feat:`, `fix:`,
  `refactor:`, `docs:`, `test:`, or `chore:`. Keep commits focused.

## Git hooks

- **pre-commit**: Biome formats/lints staged files, then ESLint fixes and checks
  them. Fixed files are re-staged.
- **pre-push**: if the push contains a `v*` tag, it runs `npm run ci` and a dry
  packing run (`node scripts/release.mjs <tag>`) before letting the push through.

Skip once with `LEFTHOOK=0 git push` or `LEFTHOOK=0 git push --tags`. Force the
tag check on a non-tag push with `FIBONA_CI_ON_PUSH=1 git push`.

## Versioning

The project uses semantic versioning. Before a release, bump the version in all
three places and keep them aligned:

- `package.json`
- `packages/core/package.json`
- `packages/cli/package.json`

`scripts/release.mjs` verifies that the core and CLI versions match the tag. A
tag must look like `v<major>.<minor>.<patch>`; a hyphen suffix such as
`v0.1.0-rc.1` is published as a GitHub prerelease.

## Release process

The release is driven by a tag. `.github/workflows/release.yml` runs on every
`v*` tag:

1. Typecheck, lint, test, and build.
2. `node scripts/release.mjs` packs both workspaces.
3. `softprops/action-gh-release` publishes the GitHub Release and assets.

The script writes:

- `oh-my-fibona-<version>.tgz` — CLI, with core bundled
- `oh-my-fibona-core-<version>.tgz` — library
- `oh-my-fibona.tgz` / `oh-my-fibona-core.tgz` — stable aliases for
  `/releases/latest/download/`
- `SHA256SUMS`
- `RELEASE_NOTES.md`

There is no npm publish step.

### Steps

1. Make sure the tree is clean and `npm run ci` passes.
2. Bump the three version fields.
3. Commit the bump, then tag and push:

```bash
git commit -am "release: v0.0.10"
git tag v0.0.10
git push origin main
git push origin v0.0.10
```

4. Watch the release workflow. Verify the assets and checksums:

```bash
gh release view v0.0.10
shasum -a 256 -c SHA256SUMS
```

### Local dry run

The release script can be run locally when the package versions match the tag:

```bash
node scripts/release.mjs v0.0.10
```

It builds, packs, and writes `release/`. The directory is disposable; CI runs the
same script.
