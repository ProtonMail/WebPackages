# Architecture

How `@protontech/account` is built, and what it would look like if we built it today. The [ADRs](./adr) record why. The [backlog](./backlog.md) and [pending decisions](./pending-decisions.md) list what's left.

## What it does

Gets a signed-in Proton session for a web app. The user signs in at account, which forks a session back to the app (`/login#selector=…`). The package pulls the fork, saves the session (encrypted) for reloads, and lists the other signed-in accounts for an account switcher.

## Consumers

- Calendar (`monorepo/project/calendar/web/app`): `AccountClient`, `LocalIdUrl`, `getLocalIdBasename` and the `SessionDto` type.
- The README examples, which are the documented contract.

No known app builds the parts itself. They're exported (since 4.0.0) so that one can.

## Parts and dependency direction

```
client/            AccountClient (the facade), SessionBootstrapClient (getSession's logic)
  │ uses all three
  ├──────────────► authorize/         forks: authorize URLs, tab state, pulling forks
  ├──────────────► account-sessions/  the sessions account has: iaas cookie, switcher list
  └──────────────► session/           the app's saved session: IndexedDB, tab memory, crypto,
                                      access type, /u/<localId> URLs
authorize/ and account-sessions/ ──► session/
session/ ──► nothing else in the package
```

Imports only go down this graph ([ADR 0002](./adr/0002-folders-by-part.md)), including type-only imports. `pnpm depcheck` fails CI otherwise ([ADR 0005](./adr/0005-enforce-the-layers.md)).

## Public surface

The export map in `package.json` is the contract. [`account.api.md`](../account.api.md) is generated from it, and `pnpm typecheck` fails when the API changes without the report being updated ([ADR 0004](./adr/0004-api-report.md)).

| Entry                                                                                                                                                                                                   | For                                                                                |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| `client/account-client.ts`                                                                                                                                                                              | Most apps: `getSession`, `getSessions`, `authorize`, `getAuthorizeLink`, `signOut` |
| `session/local-id.ts`                                                                                                                                                                                   | `/u/<localId>` URLs                                                                |
| `session/session-persistence.ts`                                                                                                                                                                        | The `SessionDto` type; saving and resuming sessions directly                       |
| `session/access-type.ts`                                                                                                                                                                                | The access type bitmask of a session                                               |
| `account-sessions/interface.ts`                                                                                                                                                                         | The API's session list type                                                        |
| `client/session-bootstrap-client.ts`, `authorize/authorize-client.ts`, `session/session-db.ts`, `session/session-mem.ts`, `account-sessions/sessions-client.ts`, `account-sessions/sessions-storage.ts` | Apps that build `AccountClient`'s parts themselves                                 |

## Where state lives

| State                                                      | Where                                   | Owner                                                         |
| ---------------------------------------------------------- | --------------------------------------- | ------------------------------------------------------------- |
| Saved sessions, key password encrypted with the client key | IndexedDB `sessions`                    | `session/session-db.ts`                                       |
| This tab's session, encrypted, key in `window.name`        | `sessionStorage` `session`              | `session/session-mem.ts`, `session/secure-session-storage.ts` |
| A requested fork's secret and the app's data               | `sessionStorage` `authorize-state-*`    | `AuthorizeState` in `authorize/authorize-client.ts`           |
| The local ids account has signed in                        | `iaas` cookie (account writes it)       | `account-sessions/sessions-storage.ts`                        |
| The client key                                             | The API (`/auth/v4/sessions/local/key`) | `session/session-persistence.ts`                              |
| The switcher list cache                                    | Memory, per `SessionsClient`            | `account-sessions/sessions-client.ts`                         |

## If we built it today

Mostly what's there now. What's left would change the API or its behaviour, so it waits in [pending decisions](./pending-decisions.md):

- `getSession` would reject with one error type when the API can't be reached (P3), and share a call already running (P1).
- `SessionBootstrapClient` would expose only `getSession` (P7), and `SessionPersistence.signOutSession` would return what `AccountClient` needs (P5).
- Public types would carry no fields nothing reads (P8), and `SessionError` would take an options object (P9).
- The tab cache wouldn't take over `window.name` (P14).

Already done: each repeated API request is made in one place (`session/session-requests.ts`), each repeated type and option is defined once, the test helpers are shared, and the API report, the layer rules and the test-helper rule keep it that way.
