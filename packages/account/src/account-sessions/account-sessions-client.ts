import type { ProtonFetch } from "@protontech/fetch/fetch.ts";
import type { AccountSessionsCookie } from "./account-sessions-cookie.ts";
import { SessionDb } from "../session/session-db.ts";
import type { SessionDbDto, SessionStore } from "../session/session-store.ts";
import { fetchClientKey } from "../session/session-requests.ts";
import type { SessionAccessTypeMask } from "../session/access-type.ts";
import type { SessionSource } from "../session/session-source.ts";

/** A signed-in session, as `auth/v4/sessions/local` lists it */
export interface LocalSessionDto {
    UID: string;
    Username?: string;
    DisplayName: string;
    LocalID: number;
    UserID: string;
    PrimaryEmail?: string;
    AccessType: SessionAccessTypeMask;
}

/** A session saved in this app, without its secrets */
export interface SavedSession {
    localId: number;
    uid: string;
    userId: string;
    persistent: boolean;
    trusted: boolean;
    accessTypeMask: SessionAccessTypeMask;
    source: SessionSource;
    /** When it was saved, in milliseconds since the epoch */
    persistedAt: number;
}

const toSavedSession = ({ data, meta }: SessionDbDto): SavedSession => ({
    localId: data.localId,
    uid: data.uid,
    userId: data.userId,
    persistent: data.persistent,
    trusted: data.trusted,
    accessTypeMask: data.accessTypeMask,
    source: data.source,
    persistedAt: meta.persistedAt,
});

const wait = (ms: number) =>
    new Promise((resolve) => {
        setTimeout(resolve, ms);
    });

interface LocalSessionsResponseDto {
    Sessions: LocalSessionDto[];
}

export class AccountSessionsClient {
    #fetch: ProtonFetch["fetch"];
    #accountSessionsCookie: AccountSessionsCookie;
    #sessionStore: SessionStore;
    // Without local sessions there's nothing to ask the API for
    #cache: { localIds: string; sessions: LocalSessionDto[] } = {
        localIds: "",
        sessions: [],
    };

    constructor({
        fetch,
        accountSessionsCookie,
        sessionStore = new SessionDb(),
    }: {
        fetch: ProtonFetch["fetch"];
        accountSessionsCookie: AccountSessionsCookie;
        sessionStore?: SessionStore;
    }) {
        this.#fetch = fetch;
        this.#accountSessionsCookie = accountSessionsCookie;
        this.#sessionStore = sessionStore;
    }

    /**
     * The signed-in sessions this app knows, e.g. for an account switcher,
     * including the one in use: from its own storage or account's `iaas`
     * cookie. Asks the API again only once those change.
     */
    async list(): Promise<LocalSessionDto[]> {
        const savedSessions = await this.#sessionStore.getAll();
        const localIds = new Set([
            ...savedSessions.map(({ data }) => data.localId),
            ...(this.#accountSessionsCookie.listLocalIds() ?? []),
        ]);
        const localIdsKey = [...localIds].sort((a, b) => a - b).join();
        if (localIdsKey === this.#cache.localIds) {
            return this.#cache.sessions;
        }

        const networkSessions = await this.#fetchSessions();
        if (!networkSessions) {
            return [];
        }
        const sessions = networkSessions.filter(({ LocalID }) =>
            localIds.has(LocalID),
        );
        this.#cache = { localIds: localIdsKey, sessions };

        const activeLocalIds = new Set(sessions.map(({ LocalID }) => LocalID));
        this.#forgetRevokedSessions(
            savedSessions.filter(
                ({ data }) => !activeLocalIds.has(data.localId),
            ),
        ).catch(() => {});

        return sessions;
    }

    /**
     * The sessions saved in this app, the last used first, without asking the
     * API: e.g. to keep the local data of their users only. Some may no
     * longer be accepted, which `list` finds out.
     */
    async listSaved(): Promise<SavedSession[]> {
        return (await this.#sessionStore.getAllByLastUse()).map(toSavedSession);
    }

    /**
     * Whether a session may be signed in, without the API: account's `iaas`
     * cookie when it lists any, otherwise the sessions saved in this app,
     * which may include one the API no longer accepts
     */
    async mayHaveSessions(): Promise<boolean> {
        if (this.#accountSessionsCookie.listLocalIds()?.length) {
            return true;
        }
        return (await this.#sessionStore.getAll()).length > 0;
    }

    /**
     * Asks the API about each saved session, one after the other, forgets the
     * ones it no longer accepts, and lists the rest, the last used first: e.g.
     * to tell whether the user has any before loading. A session the API
     * doesn't answer about is kept.
     */
    async checkSaved(): Promise<SavedSession[]> {
        const kept: SavedSession[] = [];
        for (const sessionDbDto of await this.#sessionStore.getAllByLastUse()) {
            if (await this.#forgetIfRevoked(sessionDbDto)) {
                kept.push(toSavedSession(sessionDbDto));
            }
            // As the clients repo: a little apart, but not to hold up loading
            await wait(50);
        }
        return kept;
    }

    async #forgetRevokedSessions(missingSessions: SessionDbDto[]) {
        for (const missingSession of missingSessions) {
            await this.#forgetIfRevoked(missingSession);
            // A little bit of a timeout to make it safer with race conditions and avoid spamming the API
            await wait(2_000);
        }
    }

    /**
     * Forgets the saved session if the API no longer accepts it, unless
     * another one was saved at its local id since. Returns whether it's kept.
     */
    async #forgetIfRevoked(sessionDbDto: SessionDbDto): Promise<boolean> {
        const response = await fetchClientKey(
            this.#fetch,
            sessionDbDto.data.uid,
        ).catch(() => undefined);
        if (response?.status !== 401) {
            return true;
        }
        const saved = await this.#sessionStore.get(sessionDbDto.data.localId);
        if (saved?.data.uid === sessionDbDto.data.uid) {
            await this.#sessionStore
                .delete(saved, "unauthorized")
                .catch(() => {});
        }
        return false;
    }

    async #fetchSessions() {
        const localSessionsResponse = await this.#fetch(
            new Request(`/auth/v4/sessions/local`, { method: "get" }),
        );
        const localSessionsResponseDto = (await localSessionsResponse
            .json()
            .catch(() => {})) as LocalSessionsResponseDto | undefined;
        if (
            localSessionsResponse.status === 200 &&
            Array.isArray(localSessionsResponseDto?.Sessions)
        ) {
            return localSessionsResponseDto.Sessions;
        }
    }
}
