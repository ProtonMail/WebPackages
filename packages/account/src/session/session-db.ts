import { type DBSchema, type IDBPDatabase, openDB } from "idb";
import {
    type SessionAccessTypeMask,
    selfAccessTypeMask,
} from "./access-type.ts";
import {
    decryptKeyPassword,
    encryptKeyPassword,
} from "./key-password-crypto.ts";
import {
    type OfflineKey,
    type OfflineKeyDto,
    decryptOfflineKey,
    encryptOfflineKey,
} from "./offline-key.ts";
import { SessionSource } from "./session-source.ts";

interface DataDbDto {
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
}

interface MetaDbDto {
    persistedAt: number;
    usedAt: number;
}

export interface SessionDbDto {
    data: DataDbDto;
    meta: MetaDbDto;
}

interface SessionDbSchema extends DBSchema {
    sessions: {
        value: SessionDbDto;
        key: string;
        indexes: {
            "by-used-at": number;
        };
    };
}
// Sessions saved by earlier versions have no access type or source
const withDefaults = (dto: SessionDbDto): SessionDbDto => ({
    ...dto,
    data: {
        ...dto.data,
        accessTypeMask: dto.data.accessTypeMask ?? selfAccessTypeMask,
        source: dto.data.source ?? SessionSource.Proton,
    },
});

/** A user's session that left the store */
type RemovedSessionListener = (session: {
    localId: number;
    userId: string;
}) => void | Promise<void>;

/** A store's `onRemoved` listeners */
class RemovedSessionListeners {
    #listeners = new Set<RemovedSessionListener>();

    add(listener: RemovedSessionListener): () => void {
        this.#listeners.add(listener);
        return () => {
            this.#listeners.delete(listener);
        };
    }

    /** Waits for the listeners, whose failures are theirs */
    async notify({ data }: SessionDbDto) {
        await Promise.allSettled(
            [...this.#listeners].map(async (listener) => {
                await listener({ localId: data.localId, userId: data.userId });
            }),
        );
    }
}

/** What a saved session keeps encrypted with its client key */
export interface SessionSecrets {
    keyPassword: string;
    offlineKey?: OfflineKey;
}

/**
 * Where sessions are saved, and how their secrets are encrypted there:
 * {@link SessionDb} by default
 */
export interface SessionStore {
    getAll(): Promise<SessionDbDto[]>;
    get(localId: number): Promise<SessionDbDto | undefined>;
    save(dto: SessionDbDto): Promise<void>;
    delete(dto: SessionDbDto): Promise<void>;
    /** The saved sessions, the last used first */
    getAllByLastUse(): Promise<SessionDbDto[]>;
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
    ): Promise<Pick<DataDbDto, "payload" | "offlineKey">>;
    decryptSecrets(key: CryptoKey, data: DataDbDto): Promise<SessionSecrets>;
}

export class SessionDb implements SessionStore {
    #removedListeners = new RemovedSessionListeners();

    onRemoved(listener: RemovedSessionListener): () => void {
        return this.#removedListeners.add(listener);
    }

    async encryptSecrets(
        key: CryptoKey,
        { keyPassword, offlineKey }: SessionSecrets,
    ): Promise<Pick<DataDbDto, "payload" | "offlineKey">> {
        return {
            payload: await encryptKeyPassword(key, keyPassword),
            ...(offlineKey && {
                offlineKey: await encryptOfflineKey(offlineKey, key),
            }),
        };
    }

    async decryptSecrets(
        key: CryptoKey,
        data: DataDbDto,
    ): Promise<SessionSecrets> {
        return {
            keyPassword: await decryptKeyPassword(key, data.payload),
            ...(data.offlineKey && {
                offlineKey: await decryptOfflineKey(data.offlineKey, key),
            }),
        };
    }

    /**
     * Runs `fn` on a connection of its own, closed once it's done: an open
     * connection would keep a newer version of the app, e.g. in another tab,
     * from upgrading the DB.
     */
    async #use<T>(
        fn: (db: IDBPDatabase<SessionDbSchema>) => Promise<T>,
    ): Promise<T> {
        const db = await openDB<SessionDbSchema>("sessions", 1, {
            upgrade(db) {
                const sessionStore = db.createObjectStore("sessions");
                sessionStore.createIndex("by-used-at", "meta.usedAt");
            },
        });
        try {
            return await fn(db);
        } finally {
            db.close();
        }
    }

    getAll(): Promise<SessionDbDto[]> {
        return this.#use(async (db) =>
            (await db.getAll("sessions")).map(withDefaults),
        );
    }

    get(localId: number): Promise<SessionDbDto | undefined> {
        return this.#use(async (db) => {
            const dto = await db.get("sessions", `${localId}`);
            return dto && withDefaults(dto);
        });
    }

    async save(dto: SessionDbDto) {
        const replaced = await this.#use(async (db) => {
            const tx = db.transaction("sessions", "readwrite");
            const replaced = await tx.store.get(`${dto.data.localId}`);
            await tx.store.put(dto, `${dto.data.localId}`);
            await tx.done;
            return replaced;
        });
        if (replaced && replaced.data.userId !== dto.data.userId) {
            await this.#removedListeners.notify(replaced);
        }
    }

    async delete(dto: SessionDbDto) {
        await this.#use((db) => db.delete("sessions", `${dto.data.localId}`));
        await this.#removedListeners.notify(dto);
    }

    getAllByLastUse(): Promise<SessionDbDto[]> {
        return this.#use(async (db) =>
            (await db.getAllFromIndex("sessions", "by-used-at"))
                .reverse()
                .map(withDefaults),
        );
    }

    setLastUsed(localId: number, date: number) {
        return this.#use(async (db) => {
            const tx = db.transaction("sessions", "readwrite");
            const dto = await tx.store.get(`${localId}`);
            // Not put back if another tab deleted it meanwhile, e.g. signed out
            if (dto) {
                await tx.store.put(
                    { ...dto, meta: { ...dto.meta, usedAt: date } },
                    `${localId}`,
                );
            }
            await tx.done;
        });
    }
}
