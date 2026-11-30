import { type DBSchema, type IDBPDatabase, openDB } from "idb";
import {
    type SessionAccessTypeMask,
    selfAccessTypeMask,
} from "./access-type.ts";
import type { OfflineKeyDto } from "./offline-key.ts";

interface DataDbDto {
    // Session data
    localId: number;
    uid: string;
    persistent: boolean;
    trusted: boolean;
    accessTypeMask: SessionAccessTypeMask;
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
// Sessions saved by earlier versions have no access type
const withAccessType = (dto: SessionDbDto): SessionDbDto => ({
    ...dto,
    data: {
        ...dto.data,
        accessTypeMask: dto.data.accessTypeMask ?? selfAccessTypeMask,
    },
});

export class SessionDb {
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
            (await db.getAll("sessions")).map(withAccessType),
        );
    }

    get(localId: number): Promise<SessionDbDto | undefined> {
        return this.#use(async (db) => {
            const dto = await db.get("sessions", `${localId}`);
            return dto && withAccessType(dto);
        });
    }

    async save(dto: SessionDbDto) {
        await this.#use((db) => db.put("sessions", dto, `${dto.data.localId}`));
    }

    delete(dto: SessionDbDto) {
        return this.#use((db) => db.delete("sessions", `${dto.data.localId}`));
    }

    /** The saved sessions, the last used first */
    getAllByLastUse(): Promise<SessionDbDto[]> {
        return this.#use(async (db) =>
            (await db.getAllFromIndex("sessions", "by-used-at"))
                .reverse()
                .map(withAccessType),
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
