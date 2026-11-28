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
    SessionResolver,
    type GetSessionOptions,
    type GetSessionResult,
} from "./session-resolver.ts";
import type { CookieStorage } from "@protontech/web-utils/cookie-storage.ts";
import { getRootDomain } from "@protontech/web-utils/url.ts";

export type SignOutOptions =
    /** The user signs out: the session is revoked, then signed out at account */
    | { type: "signOut"; localId: number }
    /**
     * The API no longer accepts the session: it's dropped, and account forks
     * it again if it still has it, otherwise the user signs in again, as
     * `email` if known
     */
    | { type: "unauthorized"; localId: number; email?: string };

/** {@link AccountClient.session}: this app's session */
export interface AccountClientSession {
    /**
     * Gets the session: from the fork if `url` is account's callback, from
     * storage otherwise. If there's none, returns where to send the user to
     * get one. A call while one for the same URL runs gets its result.
     */
    get<T = null>(options: GetSessionOptions<T>): Promise<GetSessionResult<T>>;
    /**
     * Signs the session out of this app, and returns where to send the user
     * next: navigate to it in this tab.
     */
    signOut(options: SignOutOptions): Promise<URL>;
}

/** {@link AccountClient.accounts}: the accounts signed in at account */
export interface AccountClientAccounts {
    /**
     * The signed-in sessions this app knows, e.g. for an account switcher,
     * including the one in use
     */
    list(): Promise<LocalSessionDto[]>;
}

/** {@link AccountClient.authorize}: sending the user to account */
export interface AccountClientAuthorize {
    /**
     * Returns where to send the user for `intent`: navigate to it in this
     * tab. The fork comes back bound to a fork secret kept in this tab, with
     * `data`, which `session.get` returns.
     */
    createUrl<T>(intent: AuthorizeIntent, data?: T): Promise<URL>;
    /**
     * Like `createUrl`, for links (`href`), which may be opened in another
     * tab: the fork isn't bound to a fork secret, and nothing is kept in this
     * tab. Prefer `createUrl` when navigating in this tab, e.g. on a plain
     * click.
     */
    getLink(intent: AuthorizeIntent): URL;
}

export class AccountClient {
    /** This app's session */
    readonly session: AccountClientSession;
    /** The accounts signed in at account, e.g. for an account switcher */
    readonly accounts: AccountClientAccounts;
    /** Sending the user to account, to switch, add an account or sign out */
    readonly authorize: AccountClientAuthorize;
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

        const sessionResolver = new SessionResolver({
            authorizeClient: this.#authorizeClient,
            sessionPersistence: this.#sessionPersistence,
            accountSessionsCookie,
        });

        const accountSessionsClient = new AccountSessionsClient({
            fetch,
            sessionDb,
            accountSessionsCookie,
        });

        this.session = {
            get: <T = null>(options: GetSessionOptions<T>) =>
                sessionResolver.resolve<T>(options),
            signOut: (options) => this.#signOut(options),
        };
        this.accounts = {
            list: () => accountSessionsClient.listSessions(),
        };
        this.authorize = {
            createUrl: <T>(intent: AuthorizeIntent, data?: T) =>
                this.#authorizeClient.createAuthorizeUrl(intent, data ?? null),
            getLink: (intent) => this.#authorizeClient.getAuthorizeLink(intent),
        };
    }

    async #signOut(options: SignOutOptions): Promise<URL> {
        const userId = await this.#sessionPersistence.removeSession(
            options.localId,
            { revoke: options.type === "signOut" },
        );
        if (options.type === "unauthorized") {
            return this.#authorizeClient.createAuthorizeUrl({
                type: "reauthorize",
                localId: options.localId,
                email: options.email,
            });
        }
        return this.#authorizeClient.createAuthorizeUrl({
            type: "sign-out",
            sessions:
                userId === undefined
                    ? []
                    : [{ localId: options.localId, userId }],
        });
    }
}
