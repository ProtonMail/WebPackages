# @protontech/account

Gets a signed-in Proton session for a web app. The user signs in at account (`account.proton.me`), which forks the session back to the app.

## Get a session

```ts
import { AccountClient } from "@protontech/account/client/account-client.ts";
import { LocalIdUrl } from "@protontech/account/session/local-id.ts";
import { ProtonFetch } from "@protontech/fetch/fetch.ts";
import { headerMiddleware } from "@protontech/fetch/middleware/headerMiddleware";
import { originMiddleware } from "@protontech/fetch/middleware/originMiddleware";
import { createPriorityMiddleware } from "@protontech/fetch/middleware/priorityMiddleware";
import { createRefreshMiddleware } from "@protontech/fetch/middleware/refreshMiddleware";
import { createRetryMiddleware } from "@protontech/fetch/middleware/retryMiddleware";
import { timeoutMiddleware } from "@protontech/fetch/middleware/timeoutMiddleware";
import { CookieStorage } from "@protontech/web-utils/cookie-storage.ts";
import { getRootDomain } from "@protontech/web-utils/url.ts";

const url = new URL(window.location.href);
// /u/1/inbox is local id 1 at /inbox
const localIdUrl = LocalIdUrl.fromUrl(url);

let localId: number | undefined;
let signingOut = false;

// The API no longer accepts the session. Until session.get returns, it handles
// that itself, and a burst of 401s signs out once.
const handleSessionExpired = async () => {
    if (localId === undefined || signingOut) {
        return;
    }
    signingOut = true;
    // Comes back with the session once account forks it again
    const returnUrl = LocalIdUrl.fromUrl(new URL(window.location.href)).url;
    window.location.assign(
        await accountClient.session.signOut({
            type: "unauthorized",
            localId,
            data: { href: returnUrl.href },
        }),
    );
};

const protonFetch = new ProtonFetch({
    config: {
        url: new URL("/api", url.origin),
        appVersion: "web-myapp@1.0.0",
        locale: "en_US",
    },
    middlewares: [
        originMiddleware,
        headerMiddleware,
        createPriorityMiddleware(),
        createRetryMiddleware(),
        // Calls handleSessionExpired when refreshing the tokens fails
        createRefreshMiddleware(handleSessionExpired),
        timeoutMiddleware,
    ],
});

const accountClient = new AccountClient({
    fetch: protonFetch.fetch,
    cookieStorage: new CookieStorage(),
    url,
    app: "proton-myapp",
    accountUrl: new URL(
        url.hostname === "localhost"
            ? "https://account.proton.me"
            : `https://account.${getRootDomain(url.hostname)}`,
    ),
});

const result = await accountClient.session.get({
    url: localIdUrl.url,
    localId: localIdUrl.localId,
    // Comes back with the session if the user goes through account
    data: { href: localIdUrl.url.href },
});

if (result.type === "unauthorized") {
    window.location.assign(result.authorizeUrl);
} else {
    localId = result.session.localId;
    protonFetch.setUid(result.session.uid);

    // Back to where the user was, off /login, whose hash holds the fork's key
    const returnUrl = new URL(result.data?.href ?? localIdUrl.url.href);
    if (returnUrl.pathname === "/login") {
        returnUrl.pathname = "/";
        returnUrl.hash = "";
    }
    returnUrl.pathname = `/u/${localId}${returnUrl.pathname}`;
    history.replaceState(null, "", returnUrl);
}
```

`result.session` also has `keyPassword`, which unlocks the user's keys, and `source`, how the user signed in (`SessionSource`, from `./session/session-source.ts`).

`session.get` rejects with a `GetSessionError` when it gets no usable answer, e.g. a 503 or offline, and `cause` says which. The user isn't signed out, so show an error they can retry from.

If neither the app nor account has `localId` (account's `iaas` cookie doesn't list it, e.g. an old bookmark), `session.get` falls back to a saved session that works and that account has, this tab's own first, then the last used. So take the local id from the session it returns, not from the URL. Without `localId` it does that straight away, and the app can keep the local id wherever it wants, without `/u/<localId>` URLs. With `email`, e.g. from `?email=`, and no local id, it goes to account instead, which picks the account with that address. With `signedOutPath`, e.g. `"/guest"`, account sends the user to that page of the app instead of its sign-in page when no account is signed in there.

The app must serve `/api` on its own origin, proxied to the Proton API, since the session lives in cookies there. It must also serve itself at `/login`, where account sends the fork in the URL hash, or at `redirectUrl`'s path if that isn't `/`. `app` must be an app account knows. On `localhost` the example uses production account, so proxy `/api` to the production API and pass `redirectUrl: new URL("/", url.origin)`. When account sends the fork off its own site like that, e.g. to localhost or a Tauri app, the fork is bound to a secret that the tab that asked for it keeps and presents when it pulls the fork.

## Sign out

```ts
window.location.assign(
    await accountClient.session.signOut({ type: "signOut", localId }),
);
```

`all: true` signs out of every account: the sessions saved here are revoked, and account revokes the rest. `clearDeviceRecovery: true` also has account delete its device recovery data of those users.

On a 401, `handleSessionExpired` above signs out with `{ type: "unauthorized", localId }`: the session is dropped without revoking it, and account forks it back if it still has it. Otherwise the user signs in again, as `email` if the app passes it. Its `data` comes back from `session.get`, as there.

## Session changes

When the user changes their password, their keys get a new key password. `accountClient.session.updateKeyPassword(session, { keyPassword })` saves the session with it, under a new client key, so that it still unlocks their keys, in this tab and wherever it's restored. Pass `offlineKey` too if the app keeps one: the old one came from the old password.

`accountClient.session.on("removed", ({ localId, userId, reason }) => …)` is called when a session leaves the app: `"signOut"` in this app, `"unauthorized"` or `"replaced"` by another user's session. `"unauthorized"` means it's no longer usable: the API refused it, e.g. it expired or the user signed out at account or in another app, or it can't be decrypted. Account forks the same user back if it still has them. Use it e.g. to delete the user's search index, after `"unauthorized"` only once it's clear the same user doesn't come back. `on("saved", …)` is called when a session is saved: from a fork, by `session.save`, or again. Each runs in the tab that made the change, which waits for it, and returns a function that stops it.

## Sessions the app gets itself

Some apps also get sessions without account, e.g. by signing in as a member of the user's organization. `accountClient.session.save(params)` saves one under its local id, where `session.get` returns it, e.g. in a new tab. It doesn't become this tab's session. Before getting one, `accountClient.session.findSaved({ userId, accessTypeMask, sources })` returns the user's saved session that the API still accepts, if there is one. `accountClient.session.unlock(localId)` unlocks a saved session with the API, e.g. to produce a fork of the account the user picks, also without making it this tab's.

## Switch or add an account

```ts
window.location.assign(
    await accountClient.authorize.createUrl({ type: "switch" }),
);
```

`{ type: "add-account" }` and `{ type: "sign-up" }` work the same way. `{ type: "sign-in" }` lets account pick: its only signed-in account without asking, e.g. for a link to a document without a local id. For an `href` that may open in a new tab, use `accountClient.authorize.getLink(intent)`.

`accountClient.accounts.list()` returns the signed-in sessions this app knows, the current one included, e.g. for an account menu: link each to `/u/${session.LocalID}/`, labelled with `DisplayName` or `PrimaryEmail`. It asks the API only when those sessions change, so it's cheap to call whenever the menu opens. `accountClient.accounts.listSaved()` lists the sessions saved in this app, without the API, e.g. to keep the local data of their users only. `accountClient.accounts.mayHaveSessions()` says, also without the API, whether a session may be signed in: account's `iaas` cookie when it lists any, otherwise the saved sessions. `accountClient.accounts.checkSaved()` first asks the API about each, one after the other, and forgets the ones it refuses, e.g. to tell before loading whether the user has any.

## Sessions saved by the clients repo

The clients repo's apps save their sessions in localStorage as `ps-<localId>`. An app that replaces one of them on the same origin can keep its sessions there, in that format:

```ts
const accountClient = new AccountClient({
    // …as above
    legacyStorage: true,
});
```

The package then reads and writes `ps-<localId>` as the clients repo does, every format since 2020, and keeps the last used local id as `llid`. So the clients repo's version of the app and this one share the sessions, e.g. while one replaces the other, and after a rollback. As there, `session.get` falls back to the last used session only: without a local id it's the one in `llid`, and when the requested one is gone and account doesn't list it, it's tried instead if account lists it.

The package keeps the tab's session in `window.name`, as the clients repo's `createSecureSessionStorage` does in its own format. Only one of them can run in an app.
