# 0001: Return the session flat, and the API's sessions from getSessions

Accepted, 2026-11-27. Mattias asked for a review with larger changes allowed. Commit a556792.

## Context

`getSession` returned the IndexedDB record: apps wrote `result.session.sessionDbDto.data.localId`, and the object carried the encrypted key password and the record's timestamps. `getSessions` returned `{ networkSession, dbSession, storedSession }`: the API's DTO plus two storage records nobody read. Any change to storage would have broken apps.

## Decision

- `SessionDto` is `SaveSessionParams` (`localId`, `uid`, `userId`, `persistent`, `trusted`, `accessTypeMask`, `keyPassword`) plus `clientKey`. `session-persistence.ts` maps the record to it, field by field, so storage fields don't leak.
- `getSessions` returns the API's `LocalSessionResponseDto[]` as they are, filtered to the sessions this app knows.
- Exports no consumer needs left the export map: `client-key.ts`, `signout-parameters.ts`, unused `AuthorizeParameters` options and `local-id.ts` helpers.

## Consequences

Breaking, in the same major as the last-used-session fallback. Calendar needs three small edits (`accountBootstrap.ts`, `main.tsx`, `accountListener.ts`).
