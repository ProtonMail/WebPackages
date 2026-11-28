# 0002: Folders by part, with imports going one way

Accepted, 2026-11-27. Mattias asked for it ("you can fix 3 already"). Commit b2ea879.

## Context

`session/` and `sessions/` were one letter apart and imported each other: `session-db` used `sessions/access-type`, the bootstrap client `sessions/sessions-storage`, and `sessions-client` `session/session-db`. Fork code, storage and orchestration all sat in `session/`.

## Decision

- `session/`: the app's saved session (persistence, IndexedDB, tab memory, crypto), plus the leaves `access-type.ts` and `local-id.ts`. Imports nothing else in the package.
- `authorize/`: forks from account. Imports only `session/`.
- `account-sessions/` (was `sessions/`): the sessions account has, i.e. the `iaas` cookie and the switcher list. Imports only `session/`.
- `client/`: `AccountClient` and `SessionBootstrapClient`, which tie the three together.

`local-id.ts` stays in `session/` so that Calendar's most used import path doesn't change.

## Consequences

Export paths of the moved files changed (breaking, same major). A change to forks stays in `authorize/`, a change to storage in `session/`.
