# 0005: Enforce the layers with dependency-cruiser

Accepted, 2026-11-28.

## Context

[ADR 0002](./0002-folders-by-part.md) set a one-way dependency direction between the folders, but only review kept it. The repo already runs dependency-cruiser in CI (`pnpm depcheck`, static job), and its `no-circular` rule skips cycles that close through `import type`.

## Decision

Two rules in the root `.dependency-cruiser.cjs`, severity error:

- `account-session-imports-no-other-part`: nothing in `session/` imports from `authorize/`, `account-sessions/` or `client/`.
- `account-parts-import-only-session`: `authorize/` and `account-sessions/` import neither each other nor `client/`.

They count type-only imports too (`tsPreCompilationDeps`). A type import against the direction couples the parts the same way, even though it isn't a runtime cycle.

## Consequences

An import against the direction fails CI, with the rule's comment pointing here. An oxlint rule would also work, but would need an override per folder. dependency-cruiser expresses "another part" with one capture group.
