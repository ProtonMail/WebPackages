import { AccountSessionsClient } from "../account-sessions/account-sessions-client.ts";
import { SessionPersistence } from "../session/session-persistence.ts";
import {
    AuthorizeClient,
    type AuthorizeClientOptions,
} from "../authorize/authorize-client.ts";
import { AuthorizeUrlClient } from "../authorize/authorize-url-client.ts";
import { SessionDb } from "../session/session-db.ts";
import { AccountSessionsCookie } from "../account-sessions/account-sessions-cookie.ts";
import { TabSessionCache } from "../session/tab-session-cache.ts";
import { SessionResolver } from "./session-resolver.ts";
import { SessionClient } from "./session-client.ts";
import type { CookieStorage } from "@protontech/web-utils/cookie-storage.ts";
import { getRootDomain } from "@protontech/web-utils/url.ts";

export type { SignOutOptions } from "./session-client.ts";

export class AccountClient {
    /** This app's session */
    readonly session: SessionClient;
    /** The accounts signed in at account, e.g. for an account switcher */
    readonly accounts: AccountSessionsClient;
    /**
     * Sending the user to account, to switch, add an account, sign up or sign
     * out
     */
    readonly authorize: AuthorizeUrlClient;

    constructor({
        fetch,
        cookieStorage,
        url,
        app,
        accountUrl,
        redirectUrl,
    }: Omit<AuthorizeClientOptions, "offlineKey"> & {
        cookieStorage: CookieStorage;
        url: URL;
    }) {
        const sessionDb = new SessionDb();
        const sessionPersistence = new SessionPersistence({
            fetch,
            sessionDb,
            tabSessionCache: new TabSessionCache(),
        });
        const authorizeClient = new AuthorizeClient({
            fetch,
            app,
            accountUrl,
            redirectUrl,
        });
        const accountSessionsCookie = new AccountSessionsCookie({
            cookieStorage,
            domain: getRootDomain(url.hostname),
        });

        this.accounts = new AccountSessionsClient({
            fetch,
            sessionDb,
            accountSessionsCookie,
        });
        this.session = new SessionClient({
            sessionResolver: new SessionResolver({
                authorizeClient,
                sessionPersistence,
                accountSessionsCookie,
            }),
            sessionPersistence,
            sessionDb,
            authorizeClient,
            accountSessionsClient: this.accounts,
        });
        this.authorize = new AuthorizeUrlClient({ authorizeClient });
    }
}
