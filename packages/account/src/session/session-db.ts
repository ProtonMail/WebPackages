import { type DBSchema, type IDBPDatabase, openDB } from "idb";
import { selfAccessTypeMask } from "./access-type.ts";
import {
    decryptKeyPassword,
    encryptKeyPassword,
} from "./key-password-crypto.ts";
import { decryptOfflineKey, encryptOfflineKey } from "./offline-key.ts";
import { SessionListeners } from "./session-listeners.ts";
import { SessionSource } from "./session-source.ts";
import type {
    DataDbDto,
    SessionEvents,
    SessionListener,
    SessionDeleteReason,
    SessionDbDto,
    SessionSecrets,
    SessionStore,
} from "./session-store.ts";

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

/** Keeps sessions in IndexedDB */
export class SessionDb implements SessionStore {
    #listeners = new SessionListeners();

    on<T extends keyof SessionEvents>(
        type: T,
        listener: SessionListener<SessionEvents[T]>,
    ): () => void {
        return this.#listeners.on(type, listener);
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
        await this.#listeners.saved(dto, replaced);
    }

    async delete(dto: SessionDbDto, reason: SessionDeleteReason) {
        await this.#use((db) => db.delete("sessions", `${dto.data.localId}`));
        await this.#listeners.removed(dto, reason);
    }

    getAllByLastUse(): Promise<SessionDbDto[]> {
        return this.#use(async (db) =>
            (await db.getAllFromIndex("sessions", "by-used-at"))
                .reverse()
                .map(withDefaults),
        );
    }

    async getLastUsedLocalId(): Promise<number | undefined> {
        return (await this.getAllByLastUse())[0]?.data.localId;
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
