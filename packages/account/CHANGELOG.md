# @protontech/account

## 6.0.0

### Major Changes

- dc2770c: `AccountClient`'s methods are grouped by what they act on, `Session` is flat, and the other exports use standard names. `session.get` falls back to another session account has, and rejects with one error type.

    When the session for the local id can't be restored and account's `iaas` cookie doesn't list it, `session.get` uses the first saved session that works and that account lists, this tab's first, then the last used, instead of going to account. It does the same without a local id. Each session it returns extends `iaas`, which Safari and Brave cap. It rejects only with `GetSessionError`, whose `cause` is `"Network error (<status>)"`, `"Network error: no response"`, e.g. offline, or `"Couldn't get the session"`.

    Changes from 5.0.0:

    - `AccountClient`: `getSession` → `session.get`, `signOut` → `session.signOut`, `getSessions` → `accounts.list`, which returns the API's `LocalSessionDto[]`, `authorize` → `authorize.createUrl`, `getAuthorizeLink` → `authorize.getLink`. The groups are classes: `SessionClient`, `AccountSessionsClient` and `AuthorizeUrlClient`.
    - `Session` (was `SessionDto`) is `{ localId, uid, userId, persistent, trusted, accessTypeMask, source, keyPassword, clientKey, persistedAt }`, not `{ sessionDbDto, keyPassword, clientKey }`. `persistedAt` is when it was saved, as `accounts.listSaved()` has it.
    - `session.get`'s types are `GetSessionOptions`, `GetSessionResult`, `AuthenticatedResult`, `UnauthorizedResult` and `GetSessionError` (were `SessionBootstrapParameters`, `…Result`, `…SuccessResult`, `…ErrorResult` and `…Error`).
    - `./authorize/authorize-client.ts` (was `./session/`):
        - `AuthorizeClient.authorize` → `createAuthorizeUrl`, `getCallbackParameters` → `parseCallbackUrl`, `AuthorizeState.fromKey` → `read`.
        - `AuthorizeIntent`'s `sign-out` takes `sessions: { localId, userId }[]` (was `userIds`), and its `reauthorize` takes the `localId`. `AuthorizeParametersOptions`' `users` is `sessions`.
        - `AuthorizeParametersOptions` loses `forkVersion`, `payloadType`, `payloadVersion` and `unauthenticatedReturnUrl`, and `ForkPayloadVersion` is removed.
        - `AuthorizeCallbackParameters`' `dto` loses `payloadType`, gets `source`, and its `payloadVersion` is a `number`. `AuthorizeCallbackQueryParameters` loses `ForkType` and `PayloadType`, and `AccountAuthorizeQueryParameters` lists only what's sent.
    - `./client/session-resolver.ts` (was `./session/session-bootstrap-client.ts`): `SessionBootstrapClient` → `SessionResolver`, its `getSession` → `resolve`. It takes `accountSessionsCookie`, and `getSessionFromCallback` and `getSessionFromStorage` are private.
    - `SessionPersistence`: `getSession(localId?)` → `restoreSession(localId)`, `getValidSession` → `checkSession`, `useSession` → `setActiveSession`, `signOutSession({ localId, type })` → `removeSession(localId, reason)`, which revokes it for `"signOut"`, not for `"unauthorized"`, and resolves to the user id. `getSessionFromMemory` and `getSessionFromStorage` are private, the `sessionMem` option is `tabSessionCache`, and `sessionDb` is `sessionStore`, which can be a `LegacySessionStore`. `SessionError` and `SessionAuthError` take `{ code, localId?, status?, json?, cause? }` and carry `localId`, not the stored record.
    - `./account-sessions/account-sessions-client.ts` (was `./sessions/sessions-client.ts`): `SessionsClient` → `AccountSessionsClient`, `getSessions` → `list`, the `sessionsStorage` option is `accountSessionsCookie`, `sessionDb` is `sessionStore` and optional, and `getLocalIdSessionString` is removed.
    - `./account-sessions/account-sessions-cookie.ts` (was `./sessions/sessions-storage.ts`): `SessionsStorage` → `AccountSessionsCookie`, `read()` → `listLocalIds()`, which returns the local ids, `update()` → `extendLifetime()`.
    - `./sessions/interface.ts` is removed: `LocalSessionResponseDto` → `LocalSessionDto`, from `./account-sessions/account-sessions-client.ts`, and `StoredSessionDto`, `LocalSessionsResponseDto`, `LocalSessionMapResultDto` and `SessionsResultDto` are gone.
    - `./sessions/access-type.ts` → `./session/access-type.ts`.
    - `./session/local-id.ts`: `getValidLocalId` → `parseLocalId`, and `stripLeadingSlash`, `stripTrailingSlash`, `stripLeadingAndTrailingSlash` and `getPathWithoutLocalId` are internal.
    - `./session/session-db.ts`, `./session/session-mem.ts`, `./session/client-key.ts` and `./session/signout-parameters.ts` are no longer exported.

### Minor Changes

- dc2770c: - **`Session.offlineKey`** is account's offline key, its Argon2 of the user's password, which account adds to forks of password sign-ins for apps that ask for it (`AuthorizeClient`'s `offlineKey`). It's saved with the session, encrypted with the client key, and a fork of a session the app already has adds its offline key to it.
    - **`session.updateKeyPassword(session, { keyPassword, offlineKey })`** saves the session with the user's new key password, e.g. after a password change, under a new client key, for this tab and wherever it's restored.
    - **`session.save(params)`** saves a session the app got itself, e.g. by signing in as an organization member, where `session.get` returns it, without making it this tab's. **`session.findSaved({ userId, accessTypeMask, sources })`** returns the user's saved session the API still accepts, and **`session.unlock(localId)`** unlocks the one saved under `localId`.
    - **`accounts.listSaved()`** lists the sessions saved in the app, without their secrets and without the API: `SavedSession`. **`accounts.checkSaved()`** asks the API about each first, and forgets the ones it refuses. **`accounts.mayHaveSessions()`** says without the API whether a session may be signed in.
    - **`session.on("saved" | "removed", listener)`** calls `listener` with `{ localId, userId, uid }` in the tab that saved or removed a session: `"saved"` from a fork, by `session.save` or again, `"removed"` with a `reason`, `"signOut"`, `"unauthorized"` or `"replaced"`, e.g. to delete the user's local data. `"signOut"` is a sign-out in this app. `"unauthorized"` also covers a sign-out at account or in another app and a session that can't be decrypted, so keep the user's data then only until it's clear whether they come back. It returns a function that stops it.
    - **`session.signOut`** takes `all`, which signs out of every account here and at account (`type=all`), and `clearDeviceRecovery` (`clear-recovery=true`). With `{ type: "unauthorized" }` it takes `data`, which `session.get` returns once account forks the session again.
    - **`session.get`** takes `email`, e.g. from `?email=`: without a local id it then goes to account, which picks that account, instead of using the last used session. It takes `signedOutPath`, e.g. `"/guest"`, the page of the app where account sends the user instead of its sign-in page when no account is signed in there (`uru`). Its `data` is optional.
    - **`AuthorizeIntent`** gets `{ type: "sign-up" }`, and `{ type: "sign-in" }`, which lets account sign in with its only account without asking, or the one the user picks there.
    - **`Session.source`** is how the user signed in, from the fork: `SessionSource` and `toSessionSource` in `./session/session-source.ts`. Sessions saved without it read as Proton.
    - **`legacyStorage: true`** keeps sessions where and how the clients repo does, in localStorage as `ps-<localId>` with the last used local id as `llid`, instead of in IndexedDB, so that the clients repo's version of an app and this one share them. It reads every format the clients repo has written since 2020, and writes today's, and `session.get` then falls back to the last used session only, as there. `LegacySessionStore` is in `./legacy/legacy-session-store.ts`, and `SessionPersistence` and `AccountSessionsClient` take any `SessionStore`.
    - Smaller additions: `ResumeIntent` takes `email` and `signedOutPath`. `SessionPersistence` gets `storeSession`, `unlockSession`, `updateKeyPassword`, `getLastUsedLocalId`, `listSavedLocalIds` and `setOfflineKey`. `./session/session-persistence.ts` exports `SaveSessionParams`, and `./authorize/authorize-client.ts` exports `AccountAuthorizeVersion` and `AccountAuthorizeType`. `AuthorizeClient` and `AuthorizeParameters` take `offlineKey`, `AuthorizeParametersOptions` takes `signOutAll`, `clearDeviceRecovery` and `signedOutPath`, and `AuthorizeError` takes `ErrorOptions`.

### Patch Changes

- dc2770c: - A `session.get` call while one for the same URL, local id and email runs gets its result. A second call, e.g. from React StrictMode, failed on the fork the first had pulled.
    - A fork that replaces a saved session revokes it, even when the API couldn't check it: `saveSession` revokes the session it replaces.
    - A saved session whose key password the client key can't decrypt is revoked, not only deleted.
    - Sign-out tells account the session's local id with its user id, so that account signs out that session, admin and delegated access ones included.
    - Sign-out keeps its `#sessions` hash on Safari before 17, which has no `URLSearchParams.size`.
    - On a 401, `session.signOut({ type: "unauthorized" })` sends `u=<localId>`, so that account forks the session back without asking if it still has it, instead of asking the user to sign in.
    - `session.get` reads the fork at `redirectUrl`'s path when that isn't `/`, where account sends it.
    - `setForkCookies` sends only what `/core/v4/auth/cookies` takes.
    - `/u/<localId>` is read the same way for the local id and the path: `/u/007/inbox` is local id 7 at `/inbox`, `//u/1/inbox` local id 1, and `getLocalIdBasename("/app", 3)` is `/app/u/3`.
    - `accounts.list` keeps its cache while a saved session is signed out, and asks again after a failed request.
    - IndexedDB connections are closed once done, so that a newer app version can upgrade the database.
    - A session signed out in another tab isn't saved back by this one.
    - A fork is bound to a fork secret only when account sends it off its own site, e.g. to localhost or a Tauri app, where the app may need it to pull the fork.
    - A tab keeps only its session's local id and client key, and decrypts the rest from the saved session, so it no longer goes on with an old key password after another tab saved the session again.
    - A failed session save keeps the API's error message.

## 5.0.0

### Major Changes

- 3f0ed24: When a fork lands on a local id that already has a working session, keep that session, with its UID and client key, and revoke the fork if it's the same session: same user, access type, persistent and trusted flags and key password. Otherwise revoke the existing session and use the fork, instead of leaving the replaced session alive on the server. Breaking: `AuthorizeClient.initialize` is replaced by `pullFork`, which no longer sets the fork's cookies, `setForkCookies` and `revokeFork`. `SessionPersistence` gets `getValidSession`, `revokeSession` and a public `useSession`.
- 82253da: Read the session access type as the API's bitmask. `LocalSessionResponseDto` now carries `AccessType` from `auth/v4/sessions/local`, and the new `sessions/access-type.ts` exports `SessionAccessTypeFlag`, `getSessionAccessTypeMask(user)` and `hasSessionAccessType`. Breaking: `SwitcherAccessTypeEnum` and `SwitcherAccessType` are removed and `StoredSessionDto` no longer has `accessType`; the `iaas` cookie is only read for local ids.

### Minor Changes

- 82253da: Keep the session's access type with the saved session. `AuthorizeClient.initialize` reads `AccessType` from the fork pull, and `SessionPersistence.saveSession` stores it as `accessTypeMask` in the session DB. Sessions saved by earlier versions read as self sessions (`0`).
- b2e55fb: Send request policies with the session requests: sign-in and session restore requests are interactive, and the sign-out request is never retried. `fetch` is now typed as `ProtonFetch["fetch"]`; `window.fetch` still fits and ignores the policies.

### Patch Changes

- Updated dependencies [4b96ee6]
- Updated dependencies [c34245a]
- Updated dependencies [4b96ee6]
- Updated dependencies [c34245a]
    - @protontech/fetch@2.0.0

## 4.0.0

### Major Changes

- a313c3c: Bind session forks to a fork secret, and configure `AccountClient` once, sending the user to account by intent.

    Forks the app requests are bound to a fork secret kept in the tab: account only gets its SHA-256 as `forkChallenge`, and `getSession` presents the secret as `x-pm-fork-secret` when pulling the fork. A leaked selector is then not enough to pull it.

    Breaking changes:

    - `new AccountClient(...)` takes the app's `app`, `accountUrl` (where account is) and optional `redirectUrl` once, instead of every call.
    - `getSession({ url, localId, data })` replaces `authorizeParameters` and `authorizeStateData`. It resolves to `{ type: "authenticated", session, data }`, with the `data` given when the fork was requested, or to `{ type: "unauthorized", authorizeUrl }`, a `URL` on account to navigate to. `secretBoundFork` is gone: forks are always bound, or unbound if the secret can't be created.
    - `authorize(intent, data?)` requests a fork for `"switch"`, `"add-account"`, `"sign-out"` or `"reauthorize"`, and resolves to the URL to navigate to in this tab. `getAuthorizeLink(intent)` returns an unbound URL for links (`href`), which may be opened in another tab.
    - `signOut({ type: "signOut" | "unauthorized", localId, email? })` resolves to the URL to send the user to next, signing them out at account or in again, instead of `"ok" | "fail"`.
    - For apps that manage sessions themselves, `AuthorizeClient` takes the same `app`, `accountUrl` and `redirectUrl`, and has the same `authorize` and `getAuthorizeLink`, instead of the static `generateAuthorizePath`. `SessionBootstrapClient.getSession` changes like `AccountClient.getSession`. `AuthorizeClient.initialize` takes the fork secret of the callback's state: `AuthorizeState.fromKey(state).forkSecret`, which is removed with `AuthorizeState.remove(state)` once the session is saved. `./session/session-db.ts`, `./session/session-mem.ts` and `./sessions/interface.ts` are now exported too, so everything `AccountClient` is built from is.
    - What's kept in `sessionStorage` while the user is at account moved to `authorize-state-` keys, so a sign-in in progress while the app updates loses its `data`. It's removed once `getSession` no longer needs it.

## 3.0.4

### Patch Changes

- Updated dependencies [7238ac4]
    - @protontech/web-utils@0.1.0

## 3.0.3

### Patch Changes

- Updated dependencies [e592f83]
- Updated dependencies [e592f83]
- Updated dependencies [e592f83]
    - @protontech/web-utils@0.0.4

## 3.0.2

### Patch Changes

- Updated dependencies [b4c32f5]
    - @protontech/web-utils@0.0.3

## 3.0.1

### Patch Changes

- acf481c: Fix fallback in bootstrap
- Updated dependencies [4f6d734]
    - @protontech/fetch@1.1.1

## 3.0.0

### Minor Changes

- aa3e772: Add in app account switcher

### Patch Changes

- Updated dependencies [aa3e772]
    - @protontech/fetch@1.1.0
    - @protontech/web-utils@0.0.2

## 2.0.0

### Minor Changes

- 07d34bf: Move session functionality into their own exports

### Patch Changes

- 6103406: Migrate crypto package from web-clients monorepo.
  Breaking change: existing `exports` paths have been updated too.
- Updated dependencies [6103406]
- Updated dependencies [f75de3d]
- Updated dependencies [ebd250e]
    - @protontech/crypto@2.0.0
    - @protontech/fetch@1.0.4

## 1.0.8

### Patch Changes

- 48e84aa: Update to new lint config
- Updated dependencies [48e84aa]
    - @protontech/fetch@1.0.4
    - @protontech/crypto@1.0.2
