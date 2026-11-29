import type {
    SessionDbDto,
    SessionDeleteReason,
    SessionEvents,
    SessionListener,
} from "./session-store.ts";

const toSessionEvent = ({ data }: SessionDbDto) => ({
    localId: data.localId,
    userId: data.userId,
    uid: data.uid,
});

/** A store's listeners, by event */
export class SessionListeners {
    #listeners: {
        [K in keyof SessionEvents]: Set<SessionListener<SessionEvents[K]>>;
    } = { saved: new Set(), removed: new Set() };

    on<T extends keyof SessionEvents>(
        type: T,
        listener: SessionListener<SessionEvents[T]>,
    ): () => void {
        const listeners = this.#listeners[type];
        listeners.add(listener);
        return () => {
            listeners.delete(listener);
        };
    }

    /**
     * Tells about `dto`, saved in place of `replaced`: if that was another
     * user's session, it was removed first
     */
    async saved(dto: SessionDbDto, replaced: SessionDbDto | undefined) {
        if (replaced && replaced.data.userId !== dto.data.userId) {
            await this.#notify("removed", {
                ...toSessionEvent(replaced),
                reason: "replaced",
            });
        }
        await this.#notify("saved", toSessionEvent(dto));
    }

    /** Tells about `dto`, deleted for `reason` */
    removed(dto: SessionDbDto, reason: SessionDeleteReason) {
        return this.#notify("removed", { ...toSessionEvent(dto), reason });
    }

    /** Waits for the listeners, whose failures are theirs */
    async #notify<T extends keyof SessionEvents>(
        type: T,
        event: SessionEvents[T],
    ) {
        await Promise.allSettled(
            [...this.#listeners[type]].map(async (listener) => {
                await listener(event);
            }),
        );
    }
}
