/**
 * This tab's session, which survives a reload but isn't written to disk: see
 * secure-session-storage.ts for how.
 */
import { getItem, setItem, clearItem } from "./secure-session-storage.ts";

export interface SessionMemDto {
    localId: number;
    keyPassword: string;
    clientKey: string;
}
interface Store {
    setItem: typeof setItem;
    getItem: typeof getItem;
    clearItem: typeof clearItem;
}

const storageKey = "session";

export class SessionMem {
    #store: Store;

    constructor(
        store: Store = {
            setItem,
            getItem,
            clearItem,
        },
    ) {
        this.#store = store;
    }

    async clear() {
        await this.#store.clearItem(storageKey).catch(() => {});
    }

    async get(localId: number | undefined): Promise<SessionMemDto | undefined> {
        try {
            const data = await this.#store.getItem(storageKey);
            if (!data) {
                return undefined;
            }
            const parsedValue = JSON.parse(data) as SessionMemDto;
            const result: SessionMemDto = {
                localId: parsedValue.localId,
                keyPassword: parsedValue.keyPassword,
                clientKey: parsedValue.clientKey,
            };
            if (localId !== undefined && result.localId !== localId) {
                return undefined;
            }
            return result;
        } catch {
            await this.clear();
            return undefined;
        }
    }

    async save(data: SessionMemDto) {
        await this.#store.setItem(storageKey, JSON.stringify(data));
    }
}
