import type { ProtonFetch } from "@protontech/fetch/fetch.ts";
import type { AccountSessionsCookie } from "./account-sessions-cookie.ts";
import { SessionDb } from "../session/session-db.ts";
import type { SessionDbDto, SessionStore } from "../session/session-store.ts";
import { fetchClientKey } from "../session/session-requests.ts";
import type { SessionAccessTypeMask } from "../session/access-type.ts";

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

interface LocalSessionsResponseDto {
    Sessions: LocalSessionDto[];
}

export class AccountSessionsClient {
    #fetch: ProtonFetch["fetch"];
    #accountSessionsCookie: AccountSessionsCookie;
    #sessionDb: SessionStore;
    // Without local sessions there's nothing to ask the API for
    #cache: { localIds: string; sessions: LocalSessionDto[] } = {
        localIds: "",
        sessions: [],
    };

    constructor({
        fetch,
        accountSessionsCookie,
        sessionDb = new SessionDb(),
    }: {
        fetch: ProtonFetch["fetch"];
        accountSessionsCookie: AccountSessionsCookie;
        sessionDb?: SessionStore;
    }) {
        this.#fetch = fetch;
        this.#accountSessionsCookie = accountSessionsCookie;
        this.#sessionDb = sessionDb;
    }

    /**
     * The signed-in sessions this app knows, e.g. for an account switcher,
     * including the one in use: from its own storage or account's `iaas`
     * cookie. Asks the API again only once those change.
     */
    async list(): Promise<LocalSessionDto[]> {
        const dbSessions = await this.#sessionDb.getAll();
        const localIds = new Set([
            ...dbSessions.map(({ data }) => data.localId),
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
            dbSessions.filter(({ data }) => !activeLocalIds.has(data.localId)),
        ).catch(() => {});

        return sessions;
    }

    async #forgetRevokedSessions(missingDbSessions: SessionDbDto[]) {
        for (const missingDbSession of missingDbSessions) {
            const response = await fetchClientKey(
                this.#fetch,
                missingDbSession.data.uid,
            );
            if (response.status === 401) {
                await this.#sessionDb.delete(missingDbSession).catch(() => {});
            }
            // A little bit of a timeout to make it safer with race conditions and avoid spamming the API
            await new Promise((resolve) => {
                setTimeout(resolve, 2_000);
            });
        }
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
