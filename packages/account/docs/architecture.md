# Architecture

`@protontech/account` gets a signed-in Proton session for a web app. The user signs in at account, which forks a session back to the app (`/login#selector=…`). The package pulls the fork, saves the session encrypted for reloads, and lists the other signed-in accounts for an account switcher. The [README](../README.md) shows how apps use it.

## Parts

```
client/             AccountClient (what apps use) and SessionResolver (session.get's logic)
  ├──► authorize/         forks: authorize URLs, the tab's fork state, pulling forks
  ├──► account-sessions/  the sessions account has: the iaas cookie, the switcher list
  └──► session/           the app's saved sessions: IndexedDB, the tab cache, crypto,
                          access type, /u/<localId> URLs
legacy/                 the sessions the clients repo saved, read only
authorize/, account-sessions/ and legacy/ ──► session/
session/ ──► nothing else in the package
```

Imports only go down this graph, type-only imports included, so that a change to forks stays in `authorize/` and a change to storage in `session/`. `.dependency-cruiser.cjs` enforces it: `pnpm depcheck` fails otherwise.

## Public surface

The export map in `package.json` is the contract. [`account.api.md`](../account.api.md) is generated from the declarations of every entry and of the internal modules they reference. `pnpm typecheck` fails when the API changes and the report hasn't been updated with `pnpm api-report`.

| Entry                                                                                                                                                                           | For                                                                                                             |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| `client/account-client.ts`                                                                                                                                                      | Most apps: `session` (`get`, `signOut`, `onRemoved`), `accounts` (`list`), `authorize` (`createUrl`, `getLink`) |
| `session/local-id.ts`                                                                                                                                                           | `/u/<localId>` URLs                                                                                             |
| `session/session-persistence.ts`                                                                                                                                                | The `Session` type, and saving and restoring sessions directly                                                  |
| `session/session-source.ts`                                                                                                                                                     | How the user signed in to a session, e.g. with SSO                                                              |
| `legacy/legacy-session-storage.ts`                                                                                                                                              | Reading the sessions the clients repo saved, e.g. to move its users to this package                             |
| `session/access-type.ts`                                                                                                                                                        | The access type bitmask of a session                                                                            |
| `client/session-resolver.ts`, `authorize/authorize-client.ts`, `account-sessions/account-sessions-client.ts` (`LocalSessionDto`), `account-sessions/account-sessions-cookie.ts` | Apps that build `AccountClient`'s parts themselves                                                              |

## session.get

On account's callback URL it pulls the fork. If the fork lands on a local id that already has the same session, it keeps that session and revokes the fork. Otherwise it saves the fork and revokes whatever it replaces. Anywhere else, for `/u/N`:

| Case                                                       | Behaviour                                                                                                                         |
| ---------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| This tab has N cached                                      | Use it, without a request                                                                                                         |
| The app has N saved and the API still accepts it           | Use it                                                                                                                            |
| The app can't restore N, and the `iaas` cookie lists N     | Fork N from account. This covers opening `/u/N` in this app for the first time                                                    |
| The app can't restore N, and the cookie exists but lacks N | Use the first saved session that works and that account lists, this tab's first, then the last used. If none works, go to account |
| The app can't restore N, and there's no cookie             | Go to account for N                                                                                                               |

Without a local id, it uses the first saved session that works, the same way. With an `email` and no local id, it goes to account, which picks that account.

The cookie only ever saves a redirect. When it's missing or stale, the user takes a redirect they didn't need, but still lands in the right account.

A call while one for the same URL, local id and email runs gets that call's result, because a fork can be pulled only once (React StrictMode runs effects twice). It rejects only with `GetSessionError`, whose `cause` is what went wrong.

## Where state lives

| State                                                                                          | Where                                   | Owner                                                               |
| ---------------------------------------------------------------------------------------------- | --------------------------------------- | ------------------------------------------------------------------- |
| Saved sessions, the key password encrypted with the client key                                 | IndexedDB `sessions`                    | `session/session-db.ts`                                             |
| The offline key, when a fork brings it, encrypted with the client key                          | IndexedDB `sessions`                    | `session/offline-key.ts`                                            |
| This tab's session, encrypted, with the key in `window.name`                                   | `sessionStorage` `session`              | `session/tab-session-cache.ts`, `session/secure-session-storage.ts` |
| A requested fork's secret and the app's data                                                   | `sessionStorage` `authorize-state-*`    | `AuthorizeState` in `authorize/authorize-client.ts`                 |
| The local ids account has signed in                                                            | The `iaas` cookie, which account writes | `account-sessions/account-sessions-cookie.ts`                       |
| The sessions the clients repo saved, read only: the key password encrypted with the client key | `localStorage` `ps-<localId>`           | `legacy/legacy-session-storage.ts`                                  |
| The client key                                                                                 | The API (`/auth/v4/sessions/local/key`) | `session/session-persistence.ts`                                    |
| The switcher list cache                                                                        | Memory, per `AccountSessionsClient`     | `account-sessions/account-sessions-client.ts`                       |

## Rules

- **Public types don't carry storage records.** `Session` is flat and `accounts.list` returns the API's `LocalSessionDto`, so storage can change without breaking apps.
- **Each `SessionDb` call opens its own IndexedDB connection and closes it.** An open connection would keep a newer app version, e.g. in another tab, from upgrading the database.
- **Each API request is made in one place.** The requests used from more than one place are in `session/session-requests.ts`.
- **`AccountClient`'s methods are grouped by what they act on:** `session`, `accounts` and `authorize`, each with short verbs, e.g. `session.get` and `authorize.createUrl`. None sit on `AccountClient` itself. Each group is a class, `SessionClient`, `AccountSessionsClient` and `AuthorizeUrlClient`, and `AccountClient` only builds them.
- **Names use one verb per meaning:**

    | Verb      | Meaning                                   |
    | --------- | ----------------------------------------- |
    | `get`     | Read, no side effects                     |
    | `list`    | Get a collection                          |
    | `create`  | Make something new, with side effects     |
    | `restore` | Load a saved session                      |
    | `check`   | Ask the API whether a session still works |
    | `revoke`  | End a session on the API                  |
    | `remove`  | Drop something locally                    |
    | `parse`   | Read a string or URL                      |
    | `handle`  | Act on account's redirect back            |
    - No `use…` methods, which read as React hooks.
    - `Dto` only for wire and storage formats.
    - Option, result and error types are named after their method, e.g. `GetSessionOptions`.
    - A class's file is named after the class.
    - Proton's own words stay: fork, pull, local id, client key.

- **Tests share `src/test-helpers.ts`.** `.dependency-cruiser.cjs` keeps the package's code from importing it.

## Known limits

- **Account writes `iaas` from JavaScript**, and Safari and Brave cap such cookies at 7 days. Every `session.get` that returns a session extends it, but after a week without any Proton app, the cookie is gone and a dead `/u/N` goes to account.
- **Account leaves OAuth and MSP sessions out of `iaas`.** If an app is opened with one, `session.get` would fall back to another account instead of forking it.
- **The tab cache is used without asking the API.** That relies on signing out at account also revoking the app's forks, including when account later reuses the local id.
- **`authorize/authorize-client.ts` holds the authorize URLs, the tab's fork state, callback parsing and the HTTP client together.** They share the authorize vocabulary and change together. Split it if it keeps growing.
