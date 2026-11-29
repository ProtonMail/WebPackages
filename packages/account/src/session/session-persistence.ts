import type { ProtonFetch } from "@protontech/fetch/fetch.ts";
import { ServiceType } from "@protontech/fetch/policy.ts";
import { SessionDb } from "./session-db.ts";
import type {
    SessionDbDto,
    SessionDeleteReason,
    SessionStore,
} from "./session-store.ts";
import { TabSessionCache, type TabSessionDto } from "./tab-session-cache.ts";
import { generateClientKey, importClientKey } from "./client-key.ts";
import { fetchClientKey, revokeChildSession } from "./session-requests.ts";
import type { SessionAccessTypeMask } from "./access-type.ts";
import type { SessionSource } from "./session-source.ts";
import type { OfflineKey } from "./offline-key.ts";
import { decryptSession } from "./decrypt-session.ts";

export type { OfflineKey } from "./offline-key.ts";

interface GetClientKeyDto {
    ClientKey: string;
}

export interface SaveSessionParams {
    localId: number;
    uid: string;
    userId: string;
    persistent: boolean;
    trusted: boolean;
    accessTypeMask: SessionAccessTypeMask;
    /** How the user signed in, e.g. with SSO */
    source: SessionSource;
    keyPassword: string;
    /**
     * From a sign-in with a password, for apps that ask account for it, see
     * `AuthorizeClientOptions.offlineKey`
     */
    offlineKey?: OfflineKey;
}

/** A session the app can use */
export interface Session extends SaveSessionParams {
    /** This session's key on the API, which encrypts its key password here */
    clientKey: string;
    /** When it was saved here, in milliseconds since the epoch */
    persistedAt: number;
}

export const SessionErrorCode = {
    Network: 0,
    Decryption: 1,
    SessionExpired: 2,
    SessionNotFound: 3,
} as const;
export type SessionErrorCode =
    (typeof SessionErrorCode)[keyof typeof SessionErrorCode];

export interface SessionErrorOptions {
    code: SessionErrorCode;
    /** The local id of the saved session it's about */
    localId?: number;
    /** The API's response status, 0 without a response */
    status?: number;
    /** The API's response body */
    json?: unknown;
    cause?: unknown;
}

export class SessionError extends Error {
    code: SessionErrorCode;
    localId: number | undefined;
    status: number;
    json: unknown;
    constructor({
        code,
        localId,
        status = 0,
        json,
        cause,
    }: SessionErrorOptions) {
        super("Session error occurred", { cause });
        this.name = new.target.name;
        this.code = code;
        this.localId = localId;
        this.status = status;
        this.json = json;
    }
}

export class SessionAuthError extends SessionError {}

export class SessionPersistence {
    #fetch: ProtonFetch["fetch"];
    #sessionStore: SessionStore;
    #tabSessionCache: TabSessionCache;

    constructor({
        fetch,
        sessionStore = new SessionDb(),
        tabSessionCache = new TabSessionCache(),
    }: {
        fetch: ProtonFetch["fetch"];
        sessionStore?: SessionStore;
        tabSessionCache?: TabSessionCache;
    }) {
        this.#fetch = fetch;
        this.#sessionStore = sessionStore;
        this.#tabSessionCache = tabSessionCache;
    }

    /**
     * The session saved under `localId`, decrypted with the client key this
     * tab keeps. Undefined if the tab has none for it, or if it no longer
     * decrypts it, e.g. after another tab saved it with a new client key.
     */
    async #restoreFromTabCache(localId: number): Promise<Session | undefined> {
        const tabSession = await this.#tabSessionCache.get(localId);
        const sessionDbDto =
            tabSession && (await this.#sessionStore.get(localId));
        if (!tabSession || !sessionDbDto) {
            return undefined;
        }
        return decryptSession(
            this.#sessionStore,
            sessionDbDto,
            tabSession.clientKey,
        ).catch(() => undefined);
    }

    /** Unlocks the saved session with its client key from the API */
    async #unlockSession(sessionDbDto: SessionDbDto): Promise<Session> {
        const response = await fetchClientKey(
            this.#fetch,
            sessionDbDto.data.uid,
            { policy: { service: ServiceType.Interactive } },
        ).catch((cause: unknown) => {
            throw new SessionError({
                code: SessionErrorCode.Network,
                localId: sessionDbDto.data.localId,
                cause,
            });
        });
        if (response.status === 401) {
            await this.#sessionStore
                .delete(sessionDbDto, "unauthorized")
                .catch(() => {});
            throw new SessionAuthError({
                code: SessionErrorCode.SessionExpired,
                localId: sessionDbDto.data.localId,
                status: response.status,
            });
        }
        const json = (await response.json().catch(() => {})) as
            GetClientKeyDto | undefined;
        if (response.status !== 200 || typeof json?.ClientKey !== "string") {
            throw new SessionError({
                code: SessionErrorCode.Network,
                localId: sessionDbDto.data.localId,
                status: response.status,
                json,
            });
        }
        try {
            return await decryptSession(
                this.#sessionStore,
                sessionDbDto,
                json.ClientKey,
            );
        } catch (error) {
            // Unusable here, so revoked, or it would stay signed in on the API.
            // Account forks the same user again, as after the API refuses it.
            await this.revokeSession(sessionDbDto.data.uid);
            await this.#sessionStore
                .delete(sessionDbDto, "unauthorized")
                .catch(() => {});
            throw new SessionAuthError({
                code: SessionErrorCode.Decryption,
                localId: sessionDbDto.data.localId,
                status: response.status,
                json,
                cause: error,
            });
        }
    }

    /**
     * Unlocks the session saved under `localId` with the API, without making
     * it the one in use. Throws SessionNotFound without one, and like
     * `restoreSession` when the API refuses it, or doesn't answer.
     */
    async unlockSession(localId: number): Promise<Session> {
        const sessionDbDto = await this.#sessionStore.get(localId);
        if (!sessionDbDto) {
            throw new SessionAuthError({
                code: SessionErrorCode.SessionNotFound,
                localId,
            });
        }
        return this.#unlockSession(sessionDbDto);
    }

    /**
     * The session saved under `localId`, if the API still accepts it. Asks the
     * API even when the session is in memory, which it may have revoked.
     */
    checkSession(localId: number): Promise<Session | undefined> {
        return this.unlockSession(localId).catch(() => undefined);
    }

    /**
     * The local ids of the saved sessions: this tab's own first, so that a
     * reload keeps its account, then the last used first
     */
    async listSavedLocalIds(): Promise<number[]> {
        const tabLocalId = (await this.#tabSessionCache.get(undefined))
            ?.localId;
        const localIds = (await this.#sessionStore.getAllByLastUse()).map(
            ({ data }) => data.localId,
        );
        return tabLocalId !== undefined && localIds.includes(tabLocalId)
            ? [
                  tabLocalId,
                  ...localIds.filter((localId) => localId !== tabLocalId),
              ]
            : localIds;
    }

    /** The local id of the session used last, which may no longer be saved */
    getLastUsedLocalId(): Promise<number | undefined> {
        return this.#sessionStore.getLastUsedLocalId();
    }

    /** Logs out the session `uid` only, not its parent or siblings */
    async revokeSession(uid: string) {
        await revokeChildSession(this.#fetch, uid);
    }

    /**
     * Makes the session the last used one, and keeps its client key in this
     * tab
     */
    async setActiveSession({ localId, clientKey }: Session) {
        const tabSessionDto: TabSessionDto = { localId, clientKey };
        await Promise.all([
            this.#sessionStore.setLastUsed(localId, Date.now()),
            this.#tabSessionCache.save(tabSessionDto),
        ]);
    }

    /**
     * Saves the session under its local id, makes it the one in use, and
     * revokes the session saved there before, if it's another one
     */
    async saveSession(data: SaveSessionParams): Promise<Session> {
        const session = await this.storeSession(data);
        await this.setActiveSession(session);
        return session;
    }

    /**
     * Saves the session under its local id, without making it the one in use,
     * and revokes the session saved there before, if it's another one
     */
    async storeSession(data: SaveSessionParams): Promise<Session> {
        const { serializedData, key } = await generateClientKey();

        let response: Response;
        try {
            response = await this.#fetch(
                new Request("/auth/v4/sessions/local/key", {
                    method: "put",
                    headers: {
                        "x-pm-uid": data.uid,
                        "content-type": "application/json",
                    },
                    body: JSON.stringify({ Key: serializedData }),
                }),
                { policy: { service: ServiceType.Interactive } },
            );
        } catch (error) {
            throw new SessionError({
                code: SessionErrorCode.Network,
                cause: error,
            });
        }
        const json: unknown = await response.json().catch(() => {});
        if (response.status === 401) {
            throw new SessionAuthError({
                code: SessionErrorCode.SessionExpired,
                status: response.status,
                json,
            });
        }
        if (response.status !== 200) {
            throw new SessionError({
                code: SessionErrorCode.Network,
                status: response.status,
                json,
            });
        }
        const now = Date.now();
        const session: Session = {
            ...data,
            clientKey: serializedData,
            persistedAt: now,
        };
        const replaced = await this.#sessionStore.get(data.localId);
        const sessionDbDto: SessionDbDto = {
            data: {
                localId: data.localId,
                uid: data.uid,
                userId: data.userId,
                persistent: data.persistent,
                trusted: data.trusted,
                accessTypeMask: data.accessTypeMask,
                source: data.source,
                ...(await this.#sessionStore.encryptSecrets(key, {
                    keyPassword: data.keyPassword,
                    offlineKey: data.offlineKey,
                })),
            },
            meta: {
                persistedAt: now,
                // Not used yet: saveSession then makes it the one in use
                usedAt: 0,
            },
        };
        await this.#sessionStore.save(sessionDbDto);
        // Only now, so that it's still there if the new one can't be saved.
        // Even if it wasn't checked, e.g. offline: this app forgets it now.
        if (replaced && replaced.data.uid !== data.uid) {
            await this.revokeSession(replaced.data.uid);
        }
        return session;
    }

    /**
     * The session saved under `localId`: from this tab's memory, otherwise
     * unlocked with the API, which drops it if the API no longer accepts it
     */
    async restoreSession(localId: number): Promise<Session> {
        const fromTab = await this.#restoreFromTabCache(localId);
        if (fromTab) {
            await this.setActiveSession(fromTab);
            return fromTab;
        }
        const sessionDbDto = await this.#sessionStore.get(localId);
        if (sessionDbDto) {
            const session = await this.#unlockSession(sessionDbDto);
            await this.setActiveSession(session);
            return session;
        }
        throw new SessionAuthError({ code: SessionErrorCode.SessionNotFound });
    }

    /**
     * Saves `session` again with the user's new key password, e.g. once they
     * changed their password, under a new client key, and makes it the one in
     * use. Its offline key, from the old password, gives way to `offlineKey`.
     * Throws SessionNotFound if `session` is no longer saved at its local
     * id, rather than replacing the session saved there since.
     */
    async updateKeyPassword(
        session: Session,
        {
            keyPassword,
            offlineKey,
        }: Pick<SaveSessionParams, "keyPassword" | "offlineKey">,
    ): Promise<Session> {
        const sessionDbDto = await this.#sessionStore.get(session.localId);
        if (sessionDbDto?.data.uid !== session.uid) {
            throw new SessionAuthError({
                code: SessionErrorCode.SessionNotFound,
                localId: session.localId,
            });
        }
        return this.saveSession({
            localId: session.localId,
            uid: session.uid,
            userId: session.userId,
            persistent: session.persistent,
            trusted: session.trusted,
            accessTypeMask: session.accessTypeMask,
            source: session.source,
            keyPassword,
            offlineKey,
        });
    }

    /**
     * Adds `offlineKey` to the saved `session`, keeping its UID and client
     * key, e.g. when a fork brings one for the same session
     */
    async setOfflineKey(
        session: Session,
        offlineKey: OfflineKey,
    ): Promise<Session> {
        const sessionDbDto = await this.#sessionStore.get(session.localId);
        if (sessionDbDto?.data.uid !== session.uid) {
            return session;
        }
        await this.#sessionStore.save({
            ...sessionDbDto,
            data: {
                ...sessionDbDto.data,
                ...(await this.#sessionStore.encryptSecrets(
                    await importClientKey(session.clientKey),
                    { keyPassword: session.keyPassword, offlineKey },
                )),
            },
        });
        return { ...session, offlineKey };
    }

    /**
     * Drops the session `localId` from this app: when the user signs out,
     * revoking it too, best effort, or when the API refuses it. Returns its
     * user id, if it was saved.
     */
    async removeSession(
        localId: number,
        reason: SessionDeleteReason,
    ): Promise<string | undefined> {
        let saved: SessionDbDto | undefined;
        try {
            saved = await this.#sessionStore.get(localId);
            if (!saved) {
                return undefined;
            }
            // The in-memory cache holds a single session. Only evict it when it
            // belongs to the account being signed out, otherwise signing out one
            // account would needlessly drop another account's cached session.
            const memSession = await this.#tabSessionCache.get(localId);
            if (memSession) {
                await this.#tabSessionCache.clear();
            }
            await this.#sessionStore.delete(saved, reason);
            if (reason === "signOut") {
                await this.#fetch(
                    new Request(`/core/v4/auth`, {
                        method: "DELETE",
                        headers: {
                            "x-pm-uid": saved.data.uid,
                        },
                    }),
                    // Sign-out waits for this and ignores failures, so don't hold it up with retries.
                    { policy: { retry: { maxRetries: 0 } } },
                ).catch(() => {});
            }
        } catch {
            // The user signs out at account all the same
        }
        return saved?.data.userId;
    }
}
