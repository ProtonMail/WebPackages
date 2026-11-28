import { type DBSchema, type IDBPDatabase, openDB } from "idb";
import {
    type SessionAccessTypeMask,
    selfAccessTypeMask,
} from "./access-type.ts";
import type { OfflineKeyDto } from "./offline-key.ts";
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

/** A user's session that left the DB */
type RemovedSessionListener = (session: {
    localId: number;
    userId: string;
}) => void | Promise<void>;

export class SessionDb {
    #removedListeners = new Set<RemovedSessionListener>();

    /**
     * Calls `listener` when a user's session leaves the DB, through this
     * instance: deleted, or saved over by another user's session. Returns a
     * function that stops it.
     */
    onRemoved(listener: RemovedSessionListener): () => void {
        this.#removedListeners.add(listener);
        return () => {
            this.#removedListeners.delete(listener);
        };
    }

    /** Waits for the listeners, whose failures are theirs */
    async #notifyRemoved({ data }: SessionDbDto) {
        await Promise.allSettled(
            [...this.#removedListeners].map(async (listener) => {
                await listener({ localId: data.localId, userId: data.userId });
            }),
        );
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
            await this.#notifyRemoved(replaced);
        }
    }

    async delete(dto: SessionDbDto) {
        await this.#use((db) => db.delete("sessions", `${dto.data.localId}`));
        await this.#notifyRemoved(dto);
    }

    /** The saved sessions, the last used first */
    getAllByLastUse(): Promise<SessionDbDto[]> {
        return this.#use(async (db) =>
            (await db.getAllFromIndex("sessions", "by-used-at"))
                .reverse()
                .map(withDefaults),
        );
    }

    /** Marks the session as used at `date`, if it's still saved */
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
