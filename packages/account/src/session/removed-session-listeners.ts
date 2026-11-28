import type { RemovedSessionListener, SessionDbDto } from "./session-store.ts";

/** A store's `onRemoved` listeners */
export class RemovedSessionListeners {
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
