# 0004: An API report from the emitted declarations, checked by typecheck

Accepted, 2026-11-28.

## Context

The export map is the package's contract, but nothing showed when a change altered it. API Extractor is the usual tool. Here it would mean a new dependency with its own TypeScript 5 (the package uses TypeScript 7), and one config per entry point, since it takes one entry point per run.

## Decision

`scripts/api-report.ts` writes `account.api.md` from the declarations `tsc -b` already emits into `dist/types`:

- The declarations of every export-map entry.
- The declarations of every internal module those declarations import. Consumers can't import those modules, but their types are part of the API anyway (API Extractor's "forgotten exports"). TypeScript keeps only the imports a declaration needs, so this is exactly what the API exposes.
- The packages the API references.

The report is formatted with the package's Prettier config, the same way lint-staged would format it. `pnpm typecheck`, which CI's static job runs, ends with `node scripts/api-report.ts --check`, and fails when the report is out of date. `pnpm api-report` updates it.

The script runs on Node 24's type stripping and is type-checked by `scripts/tsconfig.json` (the shared `node.json` preset). That keeps Node's types out of `src/`, which runs in browsers.

## Consequences

- Every change to the API shows up as a diff of `account.api.md` in review.
- A change to an internal module that the API references also shows, even if it doesn't change what consumers see. That's the price of not resolving types the way API Extractor does.
- A failed check only says the report is out of date. The diff after `pnpm api-report` shows what changed.
