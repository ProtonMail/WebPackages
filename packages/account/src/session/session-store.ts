import type { SessionAccessTypeMask } from "./access-type.ts";
import type { OfflineKey, OfflineKeyDto } from "./offline-key.ts";
import type { SessionSource } from "./session-source.ts";

export interface DataDbDto {
    // Session data
    localId: number;
    uid: string;
    persistent: boolean;
    trusted: boolean;
    accessTypeMask: SessionAccessTypeMask;
    source: SessionSource;
    // User data
    userId: string;
    payload: Uint8Array<ArrayBuffer>; // Encrypted data
    offlineKey?: OfflineKeyDto;
    /**
     * In the clients repo's format, see `LegacySessionStore`: how `payload`
     * is encrypted, and the salt of the offline key it holds
     */
    legacy?: { payloadVersion: 1 | 2 | 3; offlineKeySalt?: string };
}

interface MetaDbDto {
    persistedAt: number;
    usedAt: number;
}

export interface SessionDbDto {
    data: DataDbDto;
    meta: MetaDbDto;
}

/** What a saved session keeps encrypted with its client key */
export interface SessionSecrets {
    keyPassword: string;
    offlineKey?: OfflineKey;
}

/** A user's session that left the store */
export type RemovedSessionListener = (session: {
    localId: number;
    userId: string;
}) => void | Promise<void>;

/**
 * Where sessions are saved, and how their secrets are encrypted there:
 * `SessionDb` by default, or `LegacySessionStore`
 */
export interface SessionStore {
    getAll(): Promise<SessionDbDto[]>;
    get(localId: number): Promise<SessionDbDto | undefined>;
    save(dto: SessionDbDto): Promise<void>;
    delete(dto: SessionDbDto): Promise<void>;
    /** The saved sessions, the last used first */
    getAllByLastUse(): Promise<SessionDbDto[]>;
    /** The local id of the session used last, which may no longer be saved */
    getLastUsedLocalId(): Promise<number | undefined>;
    /** Marks the session as used at `date`, if it's still saved */
    setLastUsed(localId: number, date: number): Promise<void>;
    /**
     * Calls `listener` when a user's session leaves the store, through this
     * instance: deleted, or saved over by another user's session. Returns a
     * function that stops it.
     */
    onRemoved(listener: RemovedSessionListener): () => void;
    /** `secrets` as this store keeps them, encrypted with the client key */
    encryptSecrets(
        key: CryptoKey,
        secrets: SessionSecrets,
    ): Promise<Pick<DataDbDto, "payload" | "offlineKey" | "legacy">>;
    decryptSecrets(key: CryptoKey, data: DataDbDto): Promise<SessionSecrets>;
}
