import type { AccountSessionsClient } from "../account-sessions/account-sessions-client.ts";
import type {
    AuthorizeClient,
    SignOutSession,
} from "../authorize/authorize-client.ts";
import type {
    SessionEvents,
    SessionListener,
    SessionStore,
} from "../session/session-store.ts";
import type {
    SaveSessionParams,
    Session,
    SessionPersistence,
} from "../session/session-persistence.ts";
import type { SessionAccessTypeMask } from "../session/access-type.ts";
import type { SessionSource } from "../session/session-source.ts";
import type {
    GetSessionOptions,
    GetSessionResult,
    SessionResolver,
} from "./session-resolver.ts";

export type SignOutOptions<T = null> =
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
     * `email` if known. `data` is kept in this tab, and `session.get`
     * returns it with the session, e.g. to go back to where the user was.
     */
    | { type: "unauthorized"; localId: number; email?: string; data?: T };

/** This app's session */
export class SessionClient {
    #sessionResolver: SessionResolver;
    #sessionPersistence: SessionPersistence;
    #sessionStore: SessionStore;
    #authorizeClient: AuthorizeClient;
    #accountSessionsClient: AccountSessionsClient;

    constructor({
        sessionResolver,
        sessionPersistence,
        sessionStore,
        authorizeClient,
        accountSessionsClient,
    }: {
        sessionResolver: SessionResolver;
        sessionPersistence: SessionPersistence;
        sessionStore: SessionStore;
        authorizeClient: AuthorizeClient;
        accountSessionsClient: AccountSessionsClient;
    }) {
        this.#sessionResolver = sessionResolver;
        this.#sessionPersistence = sessionPersistence;
        this.#sessionStore = sessionStore;
        this.#authorizeClient = authorizeClient;
        this.#accountSessionsClient = accountSessionsClient;
    }

    /**
     * Gets the session: from the fork if `url` is account's callback, from
     * storage otherwise. If there's none, returns where to send the user to
     * get one. A call while one for the same URL runs gets its result.
     */
    get<T = null>(options: GetSessionOptions<T>): Promise<GetSessionResult<T>> {
        return this.#sessionResolver.resolve<T>(options);
    }

    /**
     * Signs the session out of this app, and returns where to send the user
     * next: navigate to it in this tab.
     */
    async signOut<T = null>(options: SignOutOptions<T>): Promise<URL> {
        if (options.type === "signOut" && options.all) {
            return this.#signOutAll(
                options.localId,
                options.clearDeviceRecovery,
            );
        }
        const userId = await this.#sessionPersistence.removeSession(
            options.localId,
            options.type,
        );
        if (options.type === "unauthorized") {
            return this.#authorizeClient.createAuthorizeUrl(
                {
                    type: "reauthorize",
                    localId: options.localId,
                    email: options.email,
                },
                options.data,
            );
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
     * Saves a session the app got itself rather than from account, e.g. by
     * signing in as a member of the user's organization, under its local id,
     * where `session.get` returns it, e.g. in another tab. It doesn't become
     * this tab's session. A session saved there before is revoked if it's
     * another one.
     */
    save(params: SaveSessionParams): Promise<Session> {
        return this.#sessionPersistence.storeSession(params);
    }

    /**
     * Unlocks the session saved here under `localId` with the API, without
     * making it this tab's session: e.g. to produce a fork of an account the
     * user picks. Rejects with `SessionAuthError` when there's none, or the
     * API refuses it, which forgets it, and with `SessionError` (Network)
     * when the API doesn't answer.
     */
    unlock(localId: number): Promise<Session> {
        return this.#sessionPersistence.unlockSession(localId);
    }

    /**
     * The session saved here for the user `userId`, with `accessTypeMask`
     * and one of `sources` if given, that the API still accepts, the last
     * used first: e.g. to use it rather than sign the user in again. It
     * doesn't become this tab's session.
     */
    async findSaved({
        userId,
        accessTypeMask,
        sources,
    }: {
        userId: string;
        accessTypeMask: SessionAccessTypeMask;
        sources?: SessionSource[];
    }): Promise<Session | undefined> {
        const saved = (await this.#sessionStore.getAllByLastUse()).filter(
            ({ data }) =>
                data.userId === userId &&
                data.accessTypeMask === accessTypeMask &&
                (sources === undefined || sources.includes(data.source)),
        );
        for (const { data } of saved) {
            const session = await this.#sessionPersistence.checkSession(
                data.localId,
            );
            if (session) {
                return session;
            }
        }
        return undefined;
    }

    /**
     * Saves the session with the user's new key password, e.g. once they
     * changed their password, so that it unlocks their keys again, in this
     * tab and wherever it's restored. It gets a new client key. Pass the
     * offline key of the new password if the app keeps one: the old one goes.
     * Rejects with `SessionAuthError` if the session is no longer saved here.
     */
    updateKeyPassword(
        session: Session,
        secrets: Pick<Session, "keyPassword" | "offlineKey">,
    ): Promise<Session> {
        return this.#sessionPersistence.updateKeyPassword(session, secrets);
    }

    /**
     * Calls `listener` with a user's session, in this tab, when it's:
     * - `"saved"` in this app: from a fork, by `save`, or again, e.g. by
     *   `updateKeyPassword`. E.g. to update what lists the saved sessions.
     * - `"removed"` from this app, for a `reason`: `"signOut"` in this app;
     *   `"unauthorized"`, no longer usable: the API refused it, e.g. it expired
     *   or the user signed out at account or in another app, or it can't be
     *   decrypted, and account forks the same user back if it still has them;
     *   or `"replaced"` by another user's session at its local id. E.g. to
     *   delete the user's data kept here, after `"unauthorized"` only once
     *   it's clear the same user doesn't come back.
     *
     * The step that saved or removed it waits for `listener`. Returns a
     * function that stops it.
     */
    on<T extends keyof SessionEvents>(
        type: T,
        listener: SessionListener<SessionEvents[T]>,
    ): () => void {
        return this.#sessionStore.on(type, listener);
    }

    /**
     * Revokes every session saved here, and has account revoke every one it
     * lists, as the clients repo does
     */
    async #signOutAll(localId: number, clearDeviceRecovery?: boolean) {
        // Listed first, while the session in use can still ask the API
        const listed = await this.#accountSessionsClient.list().catch(() => []);
        const localIds = new Set([
            localId,
            ...(await this.#sessionPersistence.listSavedLocalIds()),
        ]);
        const saved = await Promise.all(
            [...localIds].map(async (localId) => ({
                localId,
                userId: await this.#sessionPersistence.removeSession(
                    localId,
                    "signOut",
                ),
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
