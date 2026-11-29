import { decryptData, encryptData } from "@protontech/crypto/subtle/aesGcm.ts";
import {
    SessionAccessTypeFlag,
    type SessionAccessTypeMask,
    hasSessionAccessType,
    selfAccessTypeMask,
} from "../session/access-type.ts";
import { parseLocalId } from "../session/local-id.ts";
import { SessionListeners } from "../session/session-listeners.ts";
import type {
    SessionDbDto,
    SessionDeleteReason,
    SessionEvents,
    SessionListener,
    SessionSecrets,
    SessionStore,
} from "../session/session-store.ts";
import { toSessionSource } from "../session/session-source.ts";

const storagePrefix = "ps-";
const getStorageKey = (localId: number) => `${storagePrefix}${localId}`;
const lastUsedKey = "llid";

// `AccessType`'s Self, AdminAccess, EmergencyAccess and Msp, as masks
const accessTypeMasks = [
    selfAccessTypeMask,
    SessionAccessTypeFlag.AdminAccess,
    SessionAccessTypeFlag.DelegatedAccess,
    SessionAccessTypeFlag.OrgAccess,
];

/** As the clients repo reads it, from the fields of each era */
const getAccessTypeMask = (
    value: Record<string, unknown>,
): SessionAccessTypeMask => {
    if (typeof value.accessTypeMask === "number") {
        return value.accessTypeMask;
    }
    // Inverted into `isSelf` later
    if (value.isSubUser !== undefined) {
        return value.isSubUser === false
            ? selfAccessTypeMask
            : SessionAccessTypeFlag.AdminAccess;
    }
    if (value.isSelf !== undefined) {
        return value.isSelf === true
            ? selfAccessTypeMask
            : SessionAccessTypeFlag.AdminAccess;
    }
    return (
        (typeof value.accessType === "number"
            ? accessTypeMasks[value.accessType]
            : undefined) ?? selfAccessTypeMask
    );
};

/** The `AccessType` the clients repo writes too, for a rollback to before the mask */
const getAccessType = (mask: SessionAccessTypeMask) => {
    const index = [
        SessionAccessTypeFlag.AdminAccess,
        SessionAccessTypeFlag.DelegatedAccess,
        SessionAccessTypeFlag.OrgAccess,
    ].findIndex((flag) => hasSessionAccessType(mask, flag));
    return index + 1;
};

/** The session in `json`, if it has what it takes to be used */
const parseLegacySession = (
    localId: number,
    json: string | null,
): SessionDbDto | undefined => {
    let value: unknown;
    try {
        value = JSON.parse(json ?? "");
    } catch {
        return undefined;
    }
    if (typeof value !== "object" || value === null) {
        return undefined;
    }
    const fields = value as Record<string, unknown>;
    const { UID: uid, UserID: userId, blob } = fields;
    if (
        typeof uid !== "string" ||
        !uid ||
        typeof userId !== "string" ||
        !userId ||
        typeof blob !== "string" ||
        !blob
    ) {
        return undefined;
    }
    // A newer version of the clients repo may write a version this can't read:
    // left alone, since revoking it as undecryptable would sign its user out
    // there too
    const payloadVersion = fields.payloadVersion ?? 1;
    if (payloadVersion !== 1 && payloadVersion !== 2 && payloadVersion !== 3) {
        return undefined;
    }
    const persistedAt =
        typeof fields.persistedAt === "number" ? fields.persistedAt : 0;
    let payload: Uint8Array<ArrayBuffer>;
    try {
        payload = Uint8Array.fromBase64(blob);
    } catch {
        // Can't be decrypted, so it's revoked, as by the clients repo
        payload = new Uint8Array();
    }
    return {
        data: {
            localId,
            uid,
            userId,
            persistent:
                typeof fields.persistent === "boolean"
                    ? fields.persistent
                    : true,
            trusted: Boolean(fields.trusted),
            accessTypeMask: getAccessTypeMask(fields),
            source: toSessionSource(fields.source),
            payload,
            legacy: {
                payloadVersion,
                ...(typeof fields.offlineKeySalt === "string" &&
                    fields.offlineKeySalt && {
                        offlineKeySalt: fields.offlineKeySalt,
                    }),
            },
        },
        // The clients repo keeps the last used one in `llid`
        meta: { persistedAt, usedAt: persistedAt },
    };
};

/** As the clients repo's `setPersistedSession` writes it */
const serializeLegacySession = ({ data, meta }: SessionDbDto) => {
    if (!data.legacy) {
        throw new Error("Not encrypted by LegacySessionStore");
    }
    const { payloadVersion, offlineKeySalt } = data.legacy;
    return JSON.stringify({
        UserID: data.userId,
        UID: data.uid,
        accessTypeMask: data.accessTypeMask,
        persistent: data.persistent,
        trusted: data.trusted,
        source: data.source,
        payloadVersion,
        ...(offlineKeySalt
            ? { payloadType: "offline", offlineKeySalt }
            : { payloadType: "default" }),
        blob: data.payload.toBase64(),
        persistedAt: meta.persistedAt,
        accessType: getAccessType(data.accessTypeMask),
    });
};

const sessionAdditionalData = new TextEncoder().encode("session");

/** Each byte a character, as the clients repo wrote blobs 1 and 2 */
const toBinaryString = (bytes: Uint8Array<ArrayBuffer>) =>
    Array.from(bytes, (byte) => String.fromCharCode(byte)).join("");

const decryptBlob = async (
    key: CryptoKey,
    payload: Uint8Array<ArrayBuffer>,
    payloadVersion: 1 | 2 | 3,
) => {
    if (payloadVersion === 3) {
        return new TextDecoder().decode(
            await decryptData(key, payload, sessionAdditionalData),
        );
    }
    // With a 16-byte IV, and before 2 without additional data
    return toBinaryString(
        await decryptData(
            key,
            payload,
            payloadVersion === 2 ? sessionAdditionalData : undefined,
            true,
        ),
    );
};

/**
 * Keeps sessions where and how the clients repo does: in localStorage as
 * `ps-<localId>`, with the last used local id as `llid`, so that the clients
 * repo's version of an app and this one share them, e.g. while one replaces
 * the other, and after a rollback. It reads every format the clients repo has
 * written since 2020, and writes today's. Pass's `ps-` entries, on Pass's own
 * origin, are another format.
 */
export class LegacySessionStore implements SessionStore {
    #storage: Storage | undefined;
    #listeners = new SessionListeners();

    /** `storage` is localStorage by default */
    constructor({ storage }: { storage?: Storage } = {}) {
        this.#storage = storage;
    }

    get #localStorage() {
        return this.#storage ?? localStorage;
    }

    on<T extends keyof SessionEvents>(
        type: T,
        listener: SessionListener<SessionEvents[T]>,
    ): () => void {
        return this.#listeners.on(type, listener);
    }

    get(localId: number): Promise<SessionDbDto | undefined> {
        try {
            return Promise.resolve(
                parseLegacySession(
                    localId,
                    this.#localStorage.getItem(getStorageKey(localId)),
                ),
            );
        } catch {
            // No localStorage, e.g. blocked
            return Promise.resolve(undefined);
        }
    }

    async getAll(): Promise<SessionDbDto[]> {
        const localIds = new Set<number>();
        try {
            const storage = this.#localStorage;
            for (let index = 0; index < storage.length; index++) {
                const key = storage.key(index);
                const localId = key?.startsWith(storagePrefix)
                    ? parseLocalId(key.slice(storagePrefix.length))
                    : undefined;
                if (localId !== undefined) {
                    localIds.add(localId);
                }
            }
        } catch {
            return [];
        }
        const sessions = await Promise.all(
            [...localIds]
                .sort((a, b) => a - b)
                .map((localId) => this.get(localId)),
        );
        return sessions.filter((session) => session !== undefined);
    }

    /** The one in `llid` first, then the last saved */
    async getAllByLastUse(): Promise<SessionDbDto[]> {
        const lastUsed = await this.getLastUsedLocalId();
        return (await this.getAll()).sort(
            (a, b) =>
                Number(b.data.localId === lastUsed) -
                    Number(a.data.localId === lastUsed) ||
                b.meta.persistedAt - a.meta.persistedAt,
        );
    }

    async save(dto: SessionDbDto): Promise<void> {
        const json = serializeLegacySession(dto);
        const replaced = await this.get(dto.data.localId);
        this.#localStorage.setItem(getStorageKey(dto.data.localId), json);
        await this.#listeners.saved(dto, replaced);
    }

    async delete(
        dto: SessionDbDto,
        reason: SessionDeleteReason,
    ): Promise<void> {
        this.#localStorage.removeItem(getStorageKey(dto.data.localId));
        await this.#listeners.removed(dto, reason);
    }

    /** As the clients repo keeps it: only the last used local id */
    setLastUsed(localId: number): Promise<void> {
        if (this.#localStorage.getItem(getStorageKey(localId)) !== null) {
            this.#localStorage.setItem(lastUsedKey, `${localId}`);
        }
        return Promise.resolve();
    }

    /** `llid`, as the clients repo's `getLastUsedLocalID` reads it */
    getLastUsedLocalId(): Promise<number | undefined> {
        try {
            const localId = Number.parseInt(
                this.#localStorage.getItem(lastUsedKey) ?? "",
                10,
            );
            return Promise.resolve(localId >= 0 ? localId : undefined);
        } catch {
            return Promise.resolve(undefined);
        }
    }

    /** As the clients repo's payload version 3 */
    async encryptSecrets(
        key: CryptoKey,
        { keyPassword, offlineKey }: SessionSecrets,
    ): Promise<Pick<SessionDbDto["data"], "payload" | "legacy">> {
        const blob = JSON.stringify(
            offlineKey
                ? { keyPassword, offlineKeyPassword: offlineKey.key }
                : { keyPassword },
        );
        return {
            payload: await encryptData(
                key,
                new TextEncoder().encode(blob),
                sessionAdditionalData,
            ),
            legacy: {
                payloadVersion: 3,
                ...(offlineKey && { offlineKeySalt: offlineKey.salt }),
            },
        };
    }

    /** As the clients repo's resume reads it */
    async decryptSecrets(
        key: CryptoKey,
        { payload, legacy }: SessionDbDto["data"],
    ): Promise<SessionSecrets> {
        const { keyPassword, offlineKeyPassword } = JSON.parse(
            await decryptBlob(key, payload, legacy?.payloadVersion ?? 3),
        ) as { keyPassword?: unknown; offlineKeyPassword?: unknown };
        const offlineKeySalt = legacy?.offlineKeySalt;
        return {
            keyPassword: typeof keyPassword === "string" ? keyPassword : "",
            ...(offlineKeySalt &&
                typeof offlineKeyPassword === "string" &&
                offlineKeyPassword && {
                    offlineKey: {
                        key: offlineKeyPassword,
                        salt: offlineKeySalt,
                    },
                }),
        };
    }
}
