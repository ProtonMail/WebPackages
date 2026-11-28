import type { ProtonFetch } from "@protontech/fetch/fetch.ts";
import { ServiceType } from "@protontech/fetch/policy.ts";
import { SessionDb, type SessionDbDto } from "./session-db.ts";
import { SessionMem, type SessionMemDto } from "./session-mem.ts";
import { generateClientKey, getClientKey } from "./client-key.ts";
import { decryptBlob, encryptBlob } from "./session-blob-crypto.ts";
import { requestClientKey, revokeChildSession } from "./session-requests.ts";
import type { SessionAccessTypeMask } from "./access-type.ts";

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
    keyPassword: string;
}

/** A session the app can use */
export interface SessionDto extends SaveSessionParams {
    /** This session's key on the API, which encrypts its key password here */
    clientKey: string;
}

const toSessionDto = (
    { data }: SessionDbDto,
    keyPassword: string,
    clientKey: string,
): SessionDto => ({
    localId: data.localId,
    uid: data.uid,
    userId: data.userId,
    persistent: data.persistent,
    trusted: data.trusted,
    accessTypeMask: data.accessTypeMask,
    keyPassword,
    clientKey,
});

export const SessionErrorCode = {
    Network: 0,
    Decryption: 1,
    SessionExpired: 2,
    SessionNotFound: 3,
} as const;
export type SessionErrorCode =
    (typeof SessionErrorCode)[keyof typeof SessionErrorCode];

export class SessionError extends Error {
    code: SessionErrorCode;
    sessionDbDto: SessionDbDto | null;
    status: number;
    json: unknown;
    constructor(
        code: SessionErrorCode,
        sessionDbDto: SessionDbDto | null,
        status: number,
        json: unknown,
        originalError: unknown,
    ) {
        super("Session error occurred");
        this.name = new.target.name;
        this.code = code;
        this.sessionDbDto = sessionDbDto;
        this.status = status;
        this.json = json;
        this.cause = originalError;
    }
}

export class SessionAuthError extends SessionError {}

export class SessionPersistence {
    #fetch: ProtonFetch["fetch"];
    #sessionDb: SessionDb;
    #sessionMem: SessionMem;

    constructor({
        fetch,
        sessionDb = new SessionDb(),
        sessionMem = new SessionMem(),
    }: {
        fetch: ProtonFetch["fetch"];
        sessionDb?: SessionDb;
        sessionMem?: SessionMem;
    }) {
        this.#fetch = fetch;
        this.#sessionDb = sessionDb;
        this.#sessionMem = sessionMem;
    }

    async #getSessionFromMemory(
        localId: number,
    ): Promise<SessionDto | undefined> {
        const memSession = await this.#sessionMem.get(localId);
        if (memSession) {
            const sessionDbDto = await this.#sessionDb.get(localId);
            return (
                sessionDbDto &&
                toSessionDto(
                    sessionDbDto,
                    memSession.keyPassword,
                    memSession.clientKey,
                )
            );
        }
    }

    /** Unlocks the saved session with its client key from the API */
    async #unlockSession(sessionDbDto: SessionDbDto): Promise<SessionDto> {
        const response = await requestClientKey(
            this.#fetch,
            sessionDbDto.data.uid,
            { policy: { service: ServiceType.Interactive } },
        );
        if (response.status === 401) {
            await this.#sessionDb.delete(sessionDbDto).catch(() => {});
            throw new SessionAuthError(
                SessionErrorCode.SessionExpired,
                sessionDbDto,
                response.status,
                "",
                null,
            );
        }
        const json = (await response.json().catch(() => {})) as
            GetClientKeyDto | undefined;
        if (response.status !== 200 || typeof json?.ClientKey !== "string") {
            throw new SessionError(
                SessionErrorCode.Network,
                sessionDbDto,
                response.status,
                json,
                null,
            );
        }
        try {
            const clientKey = await getClientKey(json.ClientKey);
            const keyPassword = await decryptBlob(
                clientKey,
                sessionDbDto.data.payload,
            );
            return toSessionDto(sessionDbDto, keyPassword, json.ClientKey);
        } catch (error) {
            await this.#sessionDb.delete(sessionDbDto).catch(() => {});
            throw new SessionAuthError(
                SessionErrorCode.Decryption,
                sessionDbDto,
                response.status,
                json,
                error,
            );
        }
    }

    /**
     * The session saved under `localId`, if the API still accepts it. Asks the
     * API even when the session is in memory, which it may have revoked.
     */
    async getValidSession(localId: number): Promise<SessionDto | undefined> {
        try {
            const sessionDbDto = await this.#sessionDb.get(localId);
            return sessionDbDto && (await this.#unlockSession(sessionDbDto));
        } catch {
            return undefined;
        }
    }

    /**
     * The local ids of the saved sessions: this tab's own first, so that a
     * reload keeps its account, then the last used first
     */
    async getPreferredLocalIds(): Promise<number[]> {
        const tabLocalId = (await this.#sessionMem.get(undefined))?.localId;
        const localIds = (await this.#sessionDb.getAllByLastUse()).map(
            ({ data }) => data.localId,
        );
        return tabLocalId !== undefined && localIds.includes(tabLocalId)
            ? [
                  tabLocalId,
                  ...localIds.filter((localId) => localId !== tabLocalId),
              ]
            : localIds;
    }

    /** Logs out the session `uid` only, not its parent or siblings */
    async revokeSession(uid: string) {
        await revokeChildSession(this.#fetch, uid);
    }

    /** Makes `sessionDto` the last used session, and keeps it in memory */
    async useSession({ localId, keyPassword, clientKey }: SessionDto) {
        const memorySessionDto: SessionMemDto = {
            localId,
            keyPassword,
            clientKey,
        };
        await Promise.all([
            this.#sessionDb.setLastUsed(localId, Date.now()),
            this.#sessionMem.save(memorySessionDto),
        ]);
    }

    /**
     * Saves the session under its local id, makes it the one in use, and
     * revokes the session saved there before, if it's another one
     */
    async saveSession(data: SaveSessionParams): Promise<SessionDto> {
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
            throw new SessionError(
                SessionErrorCode.Network,
                null,
                0,
                "",
                error,
            );
        }
        const json: unknown = await response.json().catch(() => {});
        if (response.status === 401) {
            throw new SessionAuthError(
                SessionErrorCode.SessionExpired,
                null,
                response.status,
                json,
                null,
            );
        }
        if (response.status !== 200) {
            throw new SessionError(
                SessionErrorCode.Network,
                null,
                response.status,
                json,
                null,
            );
        }
        const now = Date.now();
        const sessionDbDto: SessionDbDto = {
            data: {
                localId: data.localId,
                uid: data.uid,
                userId: data.userId,
                persistent: data.persistent,
                trusted: data.trusted,
                accessTypeMask: data.accessTypeMask,
                payload: await encryptBlob(key, data.keyPassword),
            },
            meta: {
                persistedAt: now,
                usedAt: now,
            },
        };
        const replaced = await this.#sessionDb.get(data.localId);
        await this.#sessionDb.save(sessionDbDto);
        const sessionDto: SessionDto = { ...data, clientKey: serializedData };
        await this.useSession(sessionDto);
        // Only now, so that it's still there if the new one can't be saved.
        // Even if it wasn't checked, e.g. offline: this app forgets it now.
        if (replaced && replaced.data.uid !== data.uid) {
            await this.revokeSession(replaced.data.uid);
        }
        return sessionDto;
    }

    /**
     * The session saved under `localId`: from this tab's memory, otherwise
     * unlocked with the API, which drops it if the API no longer accepts it
     */
    async getSession(localId: number): Promise<SessionDto> {
        const memorySessionDto = await this.#getSessionFromMemory(localId);
        if (memorySessionDto) {
            await this.useSession(memorySessionDto);
            return memorySessionDto;
        }
        const sessionDbDto = await this.#sessionDb.get(localId);
        if (sessionDbDto) {
            const sessionDto = await this.#unlockSession(sessionDbDto);
            await this.useSession(sessionDto);
            return sessionDto;
        }
        throw new SessionAuthError(
            SessionErrorCode.SessionNotFound,
            null,
            0,
            null,
            null,
        );
    }

    async signOutSession({
        localId,
        type,
    }: {
        localId: number;
        type: "unauthorized" | "signOut";
    }): Promise<"ok" | "fail"> {
        try {
            const sessionDb = await this.#sessionDb.get(localId);
            if (!sessionDb) {
                return "fail";
            }
            // The in-memory cache holds a single session. Only evict it when it
            // belongs to the account being signed out, otherwise signing out one
            // account would needlessly drop another account's cached session.
            const memSession = await this.#sessionMem.get(localId);
            if (memSession) {
                await this.#sessionMem.clear();
            }
            await this.#sessionDb.delete(sessionDb);
            if (type === "signOut") {
                await this.#fetch(
                    new Request(`/core/v4/auth`, {
                        method: "DELETE",
                        headers: {
                            "x-pm-uid": sessionDb.data.uid,
                        },
                    }),
                    // Sign-out waits for this and ignores failures, so don't hold it up with retries.
                    { policy: { retry: { maxRetries: 0 } } },
                ).catch(() => {});
            }
            // The session has been torn down locally; that is what consumers
            // care about, so report success regardless of the server's response
            // to the revocation call.
            return "ok";
        } catch {
            return "fail";
        }
    }
}
