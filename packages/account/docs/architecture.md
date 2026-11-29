# Architecture

`@protontech/account` gets a signed-in Proton session for a web app. The user signs in at account, which forks a session back to the app (`/login#selector=…`). The package pulls the fork, saves the session encrypted, and lists the other signed-in accounts. The [README](../README.md) shows how apps use it.

## Parts

```
client/                 AccountClient, its groups, and SessionResolver (session.get)
  ├──► authorize/         forks: authorize URLs, the tab's fork state, pulling forks
  ├──► account-sessions/  what account has: the iaas cookie, the switcher list
  ├──► legacy/            saved sessions in the clients repo's format, with legacyStorage
  └──► session/           saved sessions: IndexedDB, the tab cache, crypto,
                          access type, source, /u/<localId> URLs
authorize/, account-sessions/ and legacy/ ──► session/ ──► nothing else
```

Imports only go down, type-only ones included, so that a change to forks stays in `authorize/` and one to storage in `session/`. `pnpm depcheck` enforces it with `.dependency-cruiser.cjs`.

## Public surface

The export map in `package.json` is the contract. `pnpm typecheck` fails when it changes and [`account.api.md`](../account.api.md) hasn't been updated with `pnpm api-report`.

| Entry                                                                                                                                                       | For                                                                                                                                                         |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `client/account-client.ts`                                                                                                                                  | Most apps: `session` (`get`, `signOut`, `on`), `accounts` (`list`), `authorize` (`createUrl`, `getLink`), `offline` (`enable`, `list`, `unlock`, `disable`) |
| `session/session-persistence.ts`                                                                                                                            | `Session`, and saving and restoring sessions directly                                                                                                       |
| `session/local-id.ts`, `session/access-type.ts`, `session/session-source.ts`                                                                                | `/u/<localId>` URLs, the access type bitmask, how the user signed in                                                                                        |
| `legacy/legacy-session-store.ts`                                                                                                                            | Keeping sessions in the clients repo's format (`legacyStorage`)                                                                                             |
| `client/session-resolver.ts`, `authorize/authorize-client.ts`, `account-sessions/account-sessions-client.ts`, `account-sessions/account-sessions-cookie.ts` | Building `AccountClient`'s parts yourself                                                                                                                   |

## session.get

On account's callback it pulls the fork. If the local id already has that session, it keeps it and revokes the fork. Otherwise it saves the fork and revokes the session it replaces. Elsewhere, for `/u/N`:

| Case                                       | Then                                                                                                             |
| ------------------------------------------ | ---------------------------------------------------------------------------------------------------------------- |
| This tab has N cached                      | Use it, without a request                                                                                        |
| N is saved and the API accepts it          | Use it                                                                                                           |
| N can't be restored, and `iaas` lists N    | Fork N from account, as on the first visit to `/u/N`                                                             |
| N can't be restored, and `iaas` lacks N    | The first saved session that works and that account lists, this tab's first, then the last used. Account if none |
| N can't be restored, and there's no `iaas` | Account, for N                                                                                                   |

Without a local id it falls back the same way. With `email` and no local id it goes to account. With `legacyStorage` it falls back to the last used session only, as the clients repo does: without a local id it's the one in `llid`, as if requested, and it's the only one tried instead of N. `iaas` only ever saves a redirect: when it's missing or stale, the user takes one they didn't need, but lands in the right account. A call while one for the same URL, local id and email runs gets that call's result, since a fork can be pulled only once. It rejects only with `GetSessionError`.

## Where state lives

| State                                                                                                                      | Where                                   | Owner                                                               |
| -------------------------------------------------------------------------------------------------------------------------- | --------------------------------------- | ------------------------------------------------------------------- |
| Saved sessions: the key password, and the offline key when a fork brings it, encrypted with the client key                 | IndexedDB `sessions`                    | `session/session-db.ts`, `session/offline-key.ts`                   |
| This tab's local id and client key, which decrypts the rest of its saved session, encrypted, with the key in `window.name` | `sessionStorage` `session`              | `session/tab-session-cache.ts`, `session/secure-session-storage.ts` |
| A requested fork's secret and the app's data                                                                               | `sessionStorage` `authorize-state-*`    | `authorize/authorize-client.ts`                                     |
| The local ids account has signed in                                                                                        | The `iaas` cookie, which account writes | `account-sessions/account-sessions-cookie.ts`                       |
| With `legacyStorage`, the saved sessions in the clients repo's format, and the last used local id                          | `localStorage` `ps-<localId>`, `llid`   | `legacy/legacy-session-store.ts`                                    |
| The client key                                                                                                             | The API, `/auth/v4/sessions/local/key`  | `session/session-persistence.ts`                                    |
| The switcher list cache                                                                                                    | Memory                                  | `account-sessions/account-sessions-client.ts`                       |

## Rules

- **Public types carry no storage records**, so storage can change without breaking apps.
- **Sessions are saved through a `SessionStore`** (`session/session-store.ts`), `SessionDb` or `LegacySessionStore`, which also encrypts their secrets as it keeps them.
- **Each `SessionDb` call opens and closes its own IndexedDB connection**, so that a newer app version, e.g. in another tab, can upgrade the database.
- **Each API request is made in one place.** The shared ones are in `session/session-requests.ts`.
- **`AccountClient` only builds its groups**, `session`, `accounts` and `authorize`, each a class (`SessionClient`, `AccountSessionsClient`, `AuthorizeUrlClient`) with short verbs, e.g. `session.get`.
- **One verb per meaning:**

    | Verb                | Meaning                                           |
    | ------------------- | ------------------------------------------------- |
    | `get`               | Read, no side effects                             |
    | `list`              | Get a collection                                  |
    | `create`            | Make something new, with side effects             |
    | `restore`           | Load a saved session                              |
    | `unlock`            | Decrypt a saved session with the API's client key |
    | `enable`, `disable` | Turn on or off something the user chose           |
    | `check`             | Ask the API whether a session still works         |
    | `revoke`            | End a session on the API                          |
    | `remove`            | Drop something locally                            |
    | `parse`             | Read a string or URL                              |
    | `handle`            | Act on account's redirect back                    |

    No `use…` methods, which read as React hooks. `Dto` only for wire and storage formats. Option, result and error types are named after their method, e.g. `GetSessionOptions`. A class's file is named after the class. Proton's own words stay: fork, pull, local id, client key.

- **Tests share `src/test-helpers.ts`**, which the package's code can't import.

## Known limits

- **Account writes `iaas` from JavaScript**, so Safari and Brave keep it 7 days. `session.get` extends it, but after a week without any Proton app a dead `/u/N` goes to account.
- **`iaas` leaves out OAuth and MSP sessions.** Opened with one, `session.get` falls back to another account instead of forking it.
- **The tab cache is used without asking the API.** That relies on account revoking the app's forks when it signs out, also when it later reuses the local id.
- **`authorize/authorize-client.ts` holds the authorize URLs, the fork state, callback parsing and the HTTP calls together.** They change together. Split it if it keeps growing.
