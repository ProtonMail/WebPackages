import {
    AccountSessionsClient,
    type LocalSessionDto,
} from "../account-sessions/account-sessions-client.ts";
import { SessionPersistence } from "../session/session-persistence.ts";
import {
    AuthorizeClient,
    type AuthorizeClientOptions,
    type AuthorizeIntent,
} from "../authorize/authorize-client.ts";
import { SessionDb } from "../session/session-db.ts";
import { AccountSessionsCookie } from "../account-sessions/account-sessions-cookie.ts";
import { TabSessionCache } from "../session/tab-session-cache.ts";
import {
    SessionBootstrapClient,
    type GetSessionOptions,
    type GetSessionResult,
} from "./session-bootstrap-client.ts";
import type { CookieStorage } from "@protontech/web-utils/cookie-storage.ts";
import { getRootDomain } from "@protontech/web-utils/url.ts";

export type SignOutOptions =
    /** The user signs out: the session is revoked, then signed out at account */
    | { type: "signOut"; localId: number }
    /**
     * The API no longer accepts the session: it's dropped, and the user signs
     * in again, as `email` if known
     */
    | { type: "unauthorized"; localId: number; email?: string };

export class AccountClient {
    #accountSessionsClient: AccountSessionsClient;
    #sessionBootstrapClient: SessionBootstrapClient;
    #authorizeClient: AuthorizeClient;
    #sessionPersistence: SessionPersistence;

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

        this.#sessionPersistence = new SessionPersistence({
            fetch,
            sessionDb,
            tabSessionCache: new TabSessionCache(),
        });

        this.#authorizeClient = new AuthorizeClient({
            fetch,
            app,
            accountUrl,
            redirectUrl,
        });

        const accountSessionsCookie = new AccountSessionsCookie({
            cookieStorage,
            domain: getRootDomain(url.hostname),
        });

        this.#sessionBootstrapClient = new SessionBootstrapClient({
            authorizeClient: this.#authorizeClient,
            sessionPersistence: this.#sessionPersistence,
            accountSessionsCookie,
        });

        this.#accountSessionsClient = new AccountSessionsClient({
            fetch,
            sessionDb,
            accountSessionsCookie,
        });
    }

    /**
     * Gets the session: from the fork if `url` is account's callback, from
     * storage otherwise. If there's none, returns where to send the user to
     * get one. A call while one for the same URL runs gets its result.
     */
    getSession<T = null>(
        params: GetSessionOptions<T>,
    ): Promise<GetSessionResult<T>> {
        return this.#sessionBootstrapClient.getSession<T>(params);
    }

    /**
     * The signed-in sessions this app knows, e.g. for an account switcher,
     * including the one in use
     */
    listSessions(): Promise<LocalSessionDto[]> {
        return this.#accountSessionsClient.listSessions();
    }

    /**
     * Returns where to send the user for `intent`: navigate to it in this
     * tab. The fork comes back bound to a fork secret kept in this tab, with
     * `data`, which `getSession` returns.
     */
    createAuthorizeUrl<T>(intent: AuthorizeIntent, data?: T): Promise<URL> {
        return this.#authorizeClient.createAuthorizeUrl(intent, data ?? null);
    }

    /**
     * Like {@link AccountClient.createAuthorizeUrl}, for links (`href`), which
     * may be opened in another tab: the fork isn't bound to a fork secret,
     * and nothing is kept in this tab. Prefer `createAuthorizeUrl` when
     * navigating in this tab, e.g. on a plain click.
     */
    getAuthorizeLink(intent: AuthorizeIntent): URL {
        return this.#authorizeClient.getAuthorizeLink(intent);
    }

    /**
     * Signs the session out of this app, and returns where to send the user
     * next: navigate to it in this tab.
     */
    async signOut(options: SignOutOptions): Promise<URL> {
        const userId = await this.#sessionPersistence.removeSession(
            options.localId,
            { revoke: options.type === "signOut" },
        );
        if (options.type === "unauthorized") {
            return this.createAuthorizeUrl({
                type: "reauthorize",
                email: options.email,
            });
        }
        return this.createAuthorizeUrl({
            type: "sign-out",
            userIds: userId === undefined ? [] : [userId],
        });
    }
}
