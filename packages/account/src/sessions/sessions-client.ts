import type { ProtonFetch } from "@protontech/fetch/fetch.ts";
import type { SessionsStorage } from "./sessions-storage.ts";
import type {
    LocalSessionResponseDto,
    LocalSessionsResponseDto,
} from "./interface.ts";
import type { SessionDb, SessionDbDto } from "../session/session-db.ts";

export class SessionsClient {
    #fetch: ProtonFetch["fetch"];
    #sessionsStorage: SessionsStorage;
    #sessionDb: SessionDb;
    // Without local sessions there's nothing to ask the API for
    #cache: { localIds: string; sessions: LocalSessionResponseDto[] } = {
        localIds: "",
        sessions: [],
    };

    constructor({
        fetch,
        sessionsStorage,
        sessionDb,
    }: {
        fetch: ProtonFetch["fetch"];
        sessionsStorage: SessionsStorage;
        sessionDb: SessionDb;
    }) {
        this.#fetch = fetch;
        this.#sessionsStorage = sessionsStorage;
        this.#sessionDb = sessionDb;
    }

    /**
     * The signed-in sessions this app knows, from its own storage or account's
     * `iaas` cookie. Asks the API again only once those change.
     */
    async getSessions(): Promise<LocalSessionResponseDto[]> {
        const dbSessions = await this.#sessionDb.getAll();
        const localIds = new Set([
            ...dbSessions.map(({ data }) => data.localId),
            ...(this.#sessionsStorage.read() ?? []).map(
                ({ localId }) => localId,
            ),
        ]);
        const localIdsKey = [...localIds].sort((a, b) => a - b).join();
        if (localIdsKey === this.#cache.localIds) {
            return this.#cache.sessions;
        }

        const networkSessions = await this.#getActiveSessionsDto();
        if (!networkSessions) {
            return [];
        }
        const sessions = networkSessions.filter(({ LocalID }) =>
            localIds.has(LocalID),
        );
        this.#cache = { localIds: localIdsKey, sessions };

        const activeLocalIds = new Set(sessions.map(({ LocalID }) => LocalID));
        this.#cleanupPotentiallyInactiveSessions(
            dbSessions.filter(({ data }) => !activeLocalIds.has(data.localId)),
        ).catch(() => {});

        return sessions;
    }

    async #cleanupPotentiallyInactiveSessions(
        missingDbSessions: SessionDbDto[],
    ) {
        for (const missingDbSession of missingDbSessions) {
            const response = await this.#fetch(
                new Request("/auth/v4/sessions/local/key", {
                    method: "get",
                    headers: {
                        "x-pm-uid": missingDbSession.data.uid,
                    },
                }),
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

    async #getActiveSessionsDto() {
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
