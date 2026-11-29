/**
 * This tab's session, which survives a reload but isn't written to disk: see
 * secure-session-storage.ts for how. Only its local id and client key, which
 * decrypts its secrets from the saved session.
 */
import { getItem, setItem, removeItem } from "./secure-session-storage.ts";

export interface TabSessionDto {
    localId: number;
    clientKey: string;
}
interface Store {
    setItem: typeof setItem;
    getItem: typeof getItem;
    removeItem: typeof removeItem;
}

const storageKey = "session";

export class TabSessionCache {
    #store: Store;

    constructor(
        store: Store = {
            setItem,
            getItem,
            removeItem,
        },
    ) {
        this.#store = store;
    }

    async clear() {
        await this.#store.removeItem(storageKey).catch(() => {});
    }

    async get(localId: number | undefined): Promise<TabSessionDto | undefined> {
        try {
            const data = await this.#store.getItem(storageKey);
            if (!data) {
                return undefined;
            }
            const parsedValue = JSON.parse(data) as TabSessionDto;
            const result: TabSessionDto = {
                localId: parsedValue.localId,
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

    async save(data: TabSessionDto) {
        await this.#store.setItem(storageKey, JSON.stringify(data));
    }
}
