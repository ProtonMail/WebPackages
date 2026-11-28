# @protontech/account

Gets a signed-in Proton session for a web app. The user signs in at account (`account.proton.me`), and account forks the session back to the app.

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
// Splits e.g. /u/1/inbox into localId 1 and /inbox
const localIdUrl = LocalIdUrl.fromUrl(url);

// Set once session.get returns a session
let localId: number | undefined;
let signingOut = false;

// The API no longer accepts the session: drop it and sign in again
const handleSessionExpired = async () => {
    // Before session.get returns, it handles a bad session itself. A burst of
    // 401s signs out once.
    if (localId === undefined || signingOut) {
        return;
    }
    signingOut = true;
    window.location.assign(
        await accountClient.session.signOut({ type: "unauthorized", localId }),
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
        // Sends how urgent the request is, as the `priority` header
        createPriorityMiddleware(),
        // Retries 429, 503, and other 5xx for idempotent methods
        createRetryMiddleware(),
        // Refreshes expired tokens, and calls handleSessionExpired when that fails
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
    // Comes back with the session if the user has to go through account
    data: { href: localIdUrl.url.href },
});

if (result.type === "unauthorized") {
    // No session: account signs the user in and sends them back to /login
    window.location.assign(result.authorizeUrl);
} else {
    localId = result.session.localId;
    protonFetch.setUid(result.session.uid);

    // Leave /login, back to where the user was
    // `data` only comes back from account, so on a reload stay where the user is
    const returnUrl = new URL(result.data?.href ?? localIdUrl.url.href);
    if (returnUrl.pathname === "/login") {
        // The hash holds the fork's key
        returnUrl.pathname = "/";
        returnUrl.hash = "";
    }
    returnUrl.pathname = `/u/${localId}${returnUrl.pathname}`;
    history.replaceState(null, "", returnUrl);

    // Authenticated API calls now work
    const response = await protonFetch.fetch(new Request("/core/v4/users"));
}
```

`result.session.keyPassword` unlocks the user's keys, if the app needs them. `result.session.source` is how the user signed in, e.g. `SessionSource.Saml` with SSO, from `./session/session-source.ts`.

`session.get` rejects with a `GetSessionError` when it can't get an answer, e.g. when the API answers 503 or the user is offline. Its `cause` is what went wrong. It doesn't mean the user is signed out, so show an error the user can retry from instead of sending them to account.

If the session for `localId` can't be resumed and account doesn't have it either (it isn't in account's `iaas` cookie, e.g. after an old `/u/<localId>` bookmark), `session.get` does what it does without a `localId`: it resumes a session account has that still works, this tab's own first, then the most recently used. So take the local ID from the session it returns, as above, not from the URL.

Pass `email`, e.g. from `?email=`, to get the account with that address. Without a local ID, `session.get` then sends the user to account, which picks the signed-in account with that address, rather than resuming the last used session, which may be another account. With a local ID, `email` only reaches account when no session can be resumed.

The app must serve:

- `/api` on its own origin, proxied to the Proton API. The session lives in cookies set on that origin.
- `/login`, where account sends the user back with the fork in the URL hash, or `redirectUrl`'s path if it isn't `/`. Serve the app there too, and call `session.get` as above.

`app` must be an app account knows: account uses it to find where to send the user back. On `localhost`, the example uses production account, so `/api` must proxy to the production API. Pass `redirectUrl: new URL("/", url.origin)` too, so account sends the user back to `localhost`.

### Without `/u/<localId>` URLs

`localId` is optional. Without it, `session.get` returns a session account has that still works, this tab's own first, then the most recently used, and the app keeps the local ID wherever it wants, or not at all:

```ts
const url = new URL(window.location.href);

const result = await accountClient.session.get({
    url,
    data: { href: url.href },
});

if (result.type === "unauthorized") {
    window.location.assign(result.authorizeUrl);
} else {
    localId = result.session.localId;
    protonFetch.setUid(result.session.uid);

    const returnUrl = new URL(result.data?.href ?? url.href);
    if (returnUrl.pathname === "/login") {
        returnUrl.pathname = "/";
        returnUrl.hash = "";
    }
    history.replaceState(null, "", returnUrl);
}
```

Pass `localId` again to get a specific session, e.g. one the user picked.

## Sign out

```ts
const nextUrl = await accountClient.session.signOut({
    type: "signOut",
    localId,
});
window.location.assign(nextUrl);
```

Pass `all: true` to sign out of every account, e.g. from an account switcher: every session saved here is revoked, and account revokes every one it has. Pass `clearDeviceRecovery: true` for account to delete its device recovery data of the users too.

When the API no longer accepts the session, `handleSessionExpired` above signs out with `{ type: "unauthorized", localId }` instead: the session is dropped without revoking it, and account forks it again if it still has it, otherwise the user signs in again. Pass `email` too, if the app knows it, so account signs in as the same user.

To delete what the app keeps for a user, e.g. a search index, once their session leaves the app: signed out, no longer accepted by the API, or replaced by another user's session:

```ts
accountClient.session.onRemoved(async ({ userId }) => {
    await deleteUserData(userId);
});
```

It's called in the tab that removed the session, which waits for it, e.g. before navigating to account.

## Switch or add an account

```ts
window.location.assign(
    await accountClient.authorize.createUrl({ type: "switch" }),
);
```

`{ type: "add-account" }` signs in to another account, and `{ type: "sign-up" }` creates one. For an `href` that may open in a new tab, use `accountClient.authorize.getLink(intent)`.

To list the other signed-in accounts, e.g. in an account menu:

```ts
const otherSessions = (await accountClient.accounts.list()).filter(
    (session) => session.LocalID !== localId,
);
// Link each to `/u/${session.LocalID}/`, labelled with session.DisplayName
// or session.PrimaryEmail
```

`accounts.list` asks the API only when the sessions this app knows change, so it's cheap to call, e.g. whenever the menu opens.

## Sessions saved by the clients repo

The apps in the clients repo save their sessions in localStorage, as `ps-<localId>`. An app that replaces one of them on the same origin can read those, e.g. to keep its users signed in:

```ts
import {
    LegacySessionStorage,
    decryptLegacySession,
} from "@protontech/account/legacy/legacy-session-storage.ts";

const legacySession = new LegacySessionStorage().get(localId);
// With the client key from `GET /auth/v4/sessions/local/key`, with the
// session's UID in `x-pm-uid`
const session = await decryptLegacySession(legacySession, clientKey);
```

It reads every format the clients repo has written since 2020, as the clients repo's own reader does, and only reads: the entries stay for the clients repo's apps, e.g. after a rollback. `list()` returns them all.
