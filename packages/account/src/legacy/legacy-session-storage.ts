import { decryptData } from "@protontech/crypto/subtle/aesGcm.ts";
import {
    SessionAccessTypeFlag,
    type SessionAccessTypeMask,
    selfAccessTypeMask,
} from "../session/access-type.ts";
import { importClientKey } from "../session/client-key.ts";
import { parseLocalId } from "../session/local-id.ts";
import {
    type Session,
    SessionAuthError,
    SessionErrorCode,
} from "../session/session-persistence.ts";
import {
    type SessionSource,
    toSessionSource,
} from "../session/session-source.ts";

const storagePrefix = "ps-";

/**
 * A session the clients repo saved in localStorage as `ps-<localId>`, before
 * the app used this package. Not one of Pass's, which have another format
 * under the same key, on Pass's own origin.
 */
export interface LegacySession {
    localId: number;
    uid: string;
    userId: string;
    persistent: boolean;
    trusted: boolean;
    accessTypeMask: SessionAccessTypeMask;
    source: SessionSource;
    /** When it was saved, in ms of the API's time, 0 if unknown */
    persistedAt: number;
    /**
     * The key password, and the offline key if it has one, encrypted with the
     * session's client key, see {@link decryptLegacySession}
     */
    blob: string;
    /** How `blob` is encrypted */
    payloadVersion: 1 | 2 | 3;
    /** Argon2's salt of the offline key, if it has one */
    offlineKeySalt?: string;
}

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

/** The session in `json`, if it has what it takes to be used */
const parseLegacySession = (
    localId: number,
    json: string | null,
): LegacySession | undefined => {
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
    return {
        localId,
        uid,
        userId,
        persistent:
            typeof fields.persistent === "boolean" ? fields.persistent : true,
        trusted: Boolean(fields.trusted),
        accessTypeMask: getAccessTypeMask(fields),
        source: toSessionSource(fields.source),
        persistedAt:
            typeof fields.persistedAt === "number" ? fields.persistedAt : 0,
        blob,
        payloadVersion:
            fields.payloadVersion === 2 || fields.payloadVersion === 3
                ? fields.payloadVersion
                : 1,
        ...(typeof fields.offlineKeySalt === "string" &&
            fields.offlineKeySalt && { offlineKeySalt: fields.offlineKeySalt }),
    };
};

/**
 * Reads the sessions the clients repo saved, as its own reader does, e.g. to
 * move an app's users to this package without signing them out. Reads only:
 * the entries stay for the clients repo's apps, e.g. after a rollback.
 */
export class LegacySessionStorage {
    #storage: Storage | undefined;

    /** `storage` is localStorage by default */
    constructor({ storage }: { storage?: Storage } = {}) {
        this.#storage = storage;
    }

    /** The session saved for `localId`, if there's one this package can use */
    get(localId: number): LegacySession | undefined {
        try {
            const storage = this.#storage ?? localStorage;
            return parseLegacySession(
                localId,
                storage.getItem(`${storagePrefix}${localId}`),
            );
        } catch {
            // No localStorage, e.g. blocked
            return undefined;
        }
    }

    /** The sessions saved, by local id */
    list(): LegacySession[] {
        const localIds = new Set<number>();
        try {
            const storage = this.#storage ?? localStorage;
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
        return [...localIds]
            .sort((a, b) => a - b)
            .map((localId) => this.get(localId))
            .filter((session) => session !== undefined);
    }
}

const sessionAdditionalData = new TextEncoder().encode("session");

/** Each byte a character, as the clients repo wrote blobs 1 and 2 */
const toBinaryString = (bytes: Uint8Array<ArrayBuffer>) =>
    Array.from(bytes, (byte) => String.fromCharCode(byte)).join("");

const decryptBlob = async (
    clientKey: string,
    { blob, payloadVersion }: LegacySession,
) => {
    const key = await importClientKey(clientKey);
    const data = Uint8Array.fromBase64(blob);
    if (payloadVersion === 3) {
        return new TextDecoder().decode(
            await decryptData(key, data, sessionAdditionalData),
        );
    }
    // With a 16-byte IV, and before 2 without additional data
    return toBinaryString(
        await decryptData(
            key,
            data,
            payloadVersion === 2 ? sessionAdditionalData : undefined,
            true,
        ),
    );
};

/**
 * The session in `legacySession`, decrypted with its client key from
 * `auth/v4/sessions/local/key`, as the clients repo's own resume does. Rejects
 * with a `SessionAuthError` whose code is `Decryption` if it can't be.
 */
export const decryptLegacySession = async (
    legacySession: LegacySession,
    clientKey: string,
): Promise<Session> => {
    let keyPassword: unknown;
    let offlineKeyPassword: unknown;
    try {
        ({ keyPassword, offlineKeyPassword } = JSON.parse(
            await decryptBlob(clientKey, legacySession),
        ) as { keyPassword?: unknown; offlineKeyPassword?: unknown });
    } catch (cause) {
        throw new SessionAuthError({
            code: SessionErrorCode.Decryption,
            localId: legacySession.localId,
            cause,
        });
    }
    const { offlineKeySalt } = legacySession;
    return {
        localId: legacySession.localId,
        uid: legacySession.uid,
        userId: legacySession.userId,
        persistent: legacySession.persistent,
        trusted: legacySession.trusted,
        accessTypeMask: legacySession.accessTypeMask,
        source: legacySession.source,
        keyPassword: typeof keyPassword === "string" ? keyPassword : "",
        clientKey,
        ...(offlineKeySalt &&
            typeof offlineKeyPassword === "string" &&
            offlineKeyPassword && {
                offlineKey: { key: offlineKeyPassword, salt: offlineKeySalt },
            }),
    };
};
