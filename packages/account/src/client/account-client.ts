import {
    AccountSessionsClient,
    type LocalSessionDto,
} from "../account-sessions/account-sessions-client.ts";
import {
    SessionPersistence,
    type Session,
} from "../session/session-persistence.ts";
import {
    AuthorizeClient,
    type AuthorizeClientOptions,
    type AuthorizeIntent,
    type SignOutSession,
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
    /**
     * The user signs out: the session is revoked, then signed out at account.
     * With `all`, every account this app and account know is, and with
     * `clearDeviceRecovery`, account deletes its device recovery data of
     * their users too.
     */
    | {
          type: "signOut";
          localId: number;
          all?: boolean;
          clearDeviceRecovery?: boolean;
      }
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
    /**
     * Calls `listener` when a user's saved session leaves this app, in this
     * tab: signed out, no longer accepted by the API, or replaced by another
     * user's session at its local id. E.g. to delete the user's data kept
     * here. The step that removed it waits for `listener`. Returns a
     * function that stops it.
     */
    onRemoved(
        listener: (
            session: Pick<Session, "localId" | "userId">,
        ) => void | Promise<void>,
    ): () => void;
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
    #accountSessionsClient: AccountSessionsClient;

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

        this.#accountSessionsClient = new AccountSessionsClient({
            fetch,
            sessionDb,
            accountSessionsCookie,
        });

        this.session = {
            get: <T = null>(options: GetSessionOptions<T>) =>
                sessionResolver.resolve<T>(options),
            signOut: (options) => this.#signOut(options),
            onRemoved: (listener) => sessionDb.onRemoved(listener),
        };
        this.accounts = {
            list: () => this.#accountSessionsClient.listSessions(),
        };
        this.authorize = {
            createUrl: <T>(intent: AuthorizeIntent, data?: T) =>
                this.#authorizeClient.createAuthorizeUrl(intent, data ?? null),
            getLink: (intent) => this.#authorizeClient.getAuthorizeLink(intent),
        };
    }

    async #signOut(options: SignOutOptions): Promise<URL> {
        if (options.type === "signOut" && options.all) {
            return this.#signOutAll(
                options.localId,
                options.clearDeviceRecovery,
            );
        }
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
            clearDeviceRecovery: options.clearDeviceRecovery,
        });
    }

    /**
     * Revokes every session saved here, and has account revoke every one it
     * lists, as the clients repo does
     */
    async #signOutAll(localId: number, clearDeviceRecovery?: boolean) {
        // Listed first, while the session in use can still ask the API
        const listed = await this.#accountSessionsClient
            .listSessions()
            .catch(() => []);
        const localIds = new Set([
            localId,
            ...(await this.#sessionPersistence.listSavedLocalIds()),
        ]);
        const saved = await Promise.all(
            [...localIds].map(async (localId) => ({
                localId,
                userId: await this.#sessionPersistence.removeSession(localId, {
                    revoke: true,
                }),
            })),
        );
        const sessions = new Map<string, SignOutSession>();
        for (const session of [
            ...saved,
            ...listed.map(({ LocalID, UserID }) => ({
                localId: LocalID,
                userId: UserID,
            })),
        ]) {
            if (session.userId !== undefined) {
                sessions.set(`${session.localId}:${session.userId}`, {
                    localId: session.localId,
                    userId: session.userId,
                });
            }
        }
        return this.#authorizeClient.createAuthorizeUrl({
            type: "sign-out",
            sessions: [...sessions.values()],
            all: true,
            clearDeviceRecovery,
        });
    }
}
