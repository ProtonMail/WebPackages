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

/** A user's session that the store saved */
interface SavedSessionEvent {
    localId: number;
    userId: string;
    /** The session's UID, e.g. to tell which session of that user it is */
    uid: string;
}

/**
 * Why a user's session left the store: signed out in this app; no longer
 * usable, e.g. expired, signed out at account or in another app, or not
 * decryptable; or saved over by another user's session at its local id
 */
type SessionRemovalReason = "signOut" | "unauthorized" | "replaced";

/** Why a session is deleted: `"replaced"` comes with a save */
export type SessionDeleteReason = Exclude<SessionRemovalReason, "replaced">;

/** A user's session that left the store, and why */
interface RemovedSessionEvent extends SavedSessionEvent {
    reason: SessionRemovalReason;
}

/** What a store's listeners are told, by event */
export interface SessionEvents {
    saved: SavedSessionEvent;
    removed: RemovedSessionEvent;
}

export type SessionListener<T> = (event: T) => void | Promise<void>;

/**
 * Where sessions are saved, and how their secrets are encrypted there:
 * `SessionDb` by default, or `LegacySessionStore`
 */
export interface SessionStore {
    getAll(): Promise<SessionDbDto[]>;
    get(localId: number): Promise<SessionDbDto | undefined>;
    save(dto: SessionDbDto): Promise<void>;
    /** Tells the `"removed"` listeners it left for `reason` */
    delete(dto: SessionDbDto, reason: SessionDeleteReason): Promise<void>;
    /** The saved sessions, the last used first */
    getAllByLastUse(): Promise<SessionDbDto[]>;
    /** The local id of the session used last, which may no longer be saved */
    getLastUsedLocalId(): Promise<number | undefined>;
    /** Marks the session as used at `date`, if it's still saved */
    setLastUsed(localId: number, date: number): Promise<void>;
    /**
     * Calls `listener` when a user's session is, through this instance:
     * - `"saved"` in the store: a new one, or the same one again, e.g. with a
     *   new key password.
     * - `"removed"` from it: deleted, or saved over by another user's session.
     *
     * Returns a function that stops it.
     */
    on<T extends keyof SessionEvents>(
        type: T,
        listener: SessionListener<SessionEvents[T]>,
    ): () => void;
    /** `secrets` as this store keeps them, encrypted with the client key */
    encryptSecrets(
        key: CryptoKey,
        secrets: SessionSecrets,
    ): Promise<Pick<DataDbDto, "payload" | "offlineKey" | "legacy">>;
    decryptSecrets(key: CryptoKey, data: DataDbDto): Promise<SessionSecrets>;
}
