import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import "fake-indexeddb/auto";
import {
    AccountSessionsClient,
    type LocalSessionDto,
} from "./account-sessions-client.ts";
import { SessionDb } from "../session/session-db.ts";
import { selfAccessTypeMask } from "../session/access-type.ts";
import type { AccountSessionsCookie } from "./account-sessions-cookie.ts";
import { FakeRequest, makeDbDto } from "../test-helpers.ts";

function makeNetworkDto(localId: number): LocalSessionDto {
    return {
        UID: `uid-${localId}`,
        DisplayName: `Display ${localId}`,
        LocalID: localId,
        UserID: `user-${localId}`,
        AccessType: selfAccessTypeMask,
    };
}

function makeCookie(localIds?: number[]): AccountSessionsCookie {
    return {
        listLocalIds: () => localIds,
    } as unknown as AccountSessionsCookie;
}

interface FetchOptions {
    network?: number[];
    listStatus?: number;
    listBody?: string;
    /** Maps a session uid (`uid-<localId>`) to the status of the key request. */
    keyStatusByUid?: Record<string, number>;
}

function makeFetch(opts: FetchOptions = {}) {
    const {
        network = [],
        listStatus = 200,
        listBody,
        keyStatusByUid = {},
    } = opts;
    return vi.fn((request: Request): Promise<Response> => {
        if (request.url.includes("/auth/v4/sessions/local/key")) {
            const uid = request.headers.get("x-pm-uid") ?? "";
            return Promise.resolve(
                new Response(null, { status: keyStatusByUid[uid] ?? 200 }),
            );
        }
        return Promise.resolve(
            new Response(
                listBody ??
                    JSON.stringify({ Sessions: network.map(makeNetworkDto) }),
                { status: listStatus },
            ),
        );
    });
}

/** Number of calls to the "list sessions" endpoint (ignores key requests). */
function listCallCount(fetchMock: ReturnType<typeof makeFetch>): number {
    return fetchMock.mock.calls.filter(
        ([request]) => !request.url.includes("/key"),
    ).length;
}

async function setupClient(opts: {
    db: number[];
    stored?: number[];
    fetch: ReturnType<typeof makeFetch>;
}) {
    const sessionDb = new SessionDb();
    for (const id of opts.db) {
        await sessionDb.save(makeDbDto(id));
    }
    const client = new AccountSessionsClient({
        fetch: opts.fetch as unknown as typeof window.fetch,
        accountSessionsCookie: makeCookie(opts.stored),
        sessionDb,
    });
    return { client, sessionDb };
}

beforeEach(() => {
    indexedDB = new IDBFactory();
    vi.stubGlobal("Request", FakeRequest);
});

afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
});

const getLocalIds = (sessions: LocalSessionDto[]) =>
    sessions.map(({ LocalID }) => LocalID);

describe("AccountSessionsClient without a SessionDb", () => {
    it("reads the app's saved sessions", async () => {
        await new SessionDb().save(makeDbDto(1));
        const client = new AccountSessionsClient({
            fetch: makeFetch({
                network: [1],
            }) as unknown as typeof window.fetch,
            accountSessionsCookie: makeCookie(),
        });

        expect(getLocalIds(await client.listSessions())).toEqual([1]);
    });
});

describe("listSessions", () => {
    it.each([
        ["saved and in the iaas cookie", [1, 2], [1, 2]],
        ["only in the iaas cookie", [1], [1, 2]],
        ["only saved", [1, 2], [1]],
    ])(
        "returns the API's sessions this app knows, %s",
        async (_, db, stored) => {
            const fetch = makeFetch({ network: [1, 2, 3] });
            const { client } = await setupClient({ db, stored, fetch });

            expect(await client.listSessions()).toEqual([
                makeNetworkDto(1),
                makeNetworkDto(2),
            ]);
        },
    );

    it("excludes local sessions not returned by the network", async () => {
        const fetch = makeFetch({ network: [1] });
        const { client } = await setupClient({
            db: [1, 2],
            stored: [1, 2],
            fetch,
        });

        expect(getLocalIds(await client.listSessions())).toEqual([1]);
    });

    it("doesn't ask the API without local sessions", async () => {
        const fetch = makeFetch({ network: [1] });
        const { client } = await setupClient({ db: [], fetch });

        expect(await client.listSessions()).toEqual([]);
        expect(fetch).not.toHaveBeenCalled();
    });

    it("returns an empty list when the network request fails", async () => {
        const fetch = makeFetch({ network: [1], listStatus: 500 });
        const { client } = await setupClient({ db: [1], stored: [1], fetch });

        expect(await client.listSessions()).toEqual([]);
    });

    it("returns an empty list when the network body is not an array", async () => {
        const fetch = makeFetch({ listBody: "{}", listStatus: 200 });
        const { client } = await setupClient({ db: [1], stored: [1], fetch });

        expect(await client.listSessions()).toEqual([]);
    });
});

describe("listSessions caching", () => {
    it.each([
        ["all local sessions are active", [1, 2]],
        ["a local session isn't active", [1]],
    ])(
        "does not hit the network again when local sessions are unchanged and %s",
        async (_, network) => {
            const fetch = makeFetch({ network });
            const { client } = await setupClient({
                db: [1, 2],
                stored: [1, 2],
                fetch,
            });

            const first = await client.listSessions();
            const second = await client.listSessions();

            expect(listCallCount(fetch)).toBe(1);
            expect(second).toBe(first);
        },
    );

    it("hits the network again when local sessions change", async () => {
        const fetch = makeFetch({ network: [1, 2, 3] });
        const { client, sessionDb } = await setupClient({
            db: [1, 2],
            stored: [1, 2],
            fetch,
        });

        const first = await client.listSessions();
        expect(getLocalIds(first)).toEqual([1, 2]);

        // A new local session appears, so the cache key no longer matches.
        await sessionDb.save(makeDbDto(3));
        const second = await client.listSessions();

        expect(listCallCount(fetch)).toBe(2);
        expect(getLocalIds(second)).toEqual([1, 2, 3]);
    });

    it("hits the network again after it failed, without cleaning up", async () => {
        const fetch = makeFetch({ network: [1], listStatus: 500 });
        const { client } = await setupClient({ db: [1], fetch });

        await client.listSessions();
        await client.listSessions();

        // Only the list requests: no session key is checked
        expect(fetch).toHaveBeenCalledTimes(2);
    });
});

describe("listSessions cleanup of inactive sessions", () => {
    const realSetTimeout = globalThis.setTimeout;

    beforeEach(() => {
        // Collapse the 2s throttle between cleanup iterations to a real
        // zero-delay timer so the sequential loop finishes quickly without
        // disrupting fake-indexeddb's scheduling.
        vi.stubGlobal("setTimeout", (callback: () => void) =>
            realSetTimeout(callback, 0),
        );
    });

    /**
     * Cleanup runs as a fire-and-forget task inside listSessions, so there is no
     * promise to await. This fetch mock records key requests and lets a test
     * wait until a given number of them have been handled — at which point all
     * earlier (sequential) cleanup steps, including any DB deletions, are done.
     */
    function makeCleanupFetch(opts: {
        network: number[];
        keyStatusByUid?: Record<string, number>;
    }) {
        const keyUids: string[] = [];
        const waiters: { count: number; resolve: () => void }[] = [];
        const fetch = vi.fn(
            (request: Request, _init?: unknown): Promise<Response> => {
                if (request.url.includes("/key")) {
                    const uid = request.headers.get("x-pm-uid") ?? "";
                    keyUids.push(uid);
                    for (const waiter of waiters) {
                        if (keyUids.length >= waiter.count) {
                            waiter.resolve();
                        }
                    }
                    return Promise.resolve(
                        new Response(null, {
                            status: opts.keyStatusByUid?.[uid] ?? 200,
                        }),
                    );
                }
                return Promise.resolve(
                    new Response(
                        JSON.stringify({
                            Sessions: opts.network.map(makeNetworkDto),
                        }),
                        { status: 200 },
                    ),
                );
            },
        );
        const whenKeyRequests = (count: number) =>
            new Promise<void>((resolve) => {
                if (keyUids.length >= count) {
                    resolve();
                } else {
                    waiters.push({ count, resolve });
                }
            });
        return { fetch, keyUids, whenKeyRequests };
    }

    it("deletes DB sessions revoked by the network (401) and keeps the rest", async () => {
        const { fetch, keyUids, whenKeyRequests } = makeCleanupFetch({
            network: [1],
            keyStatusByUid: { "uid-2": 401, "uid-3": 200 },
        });
        const { client, sessionDb } = await setupClient({
            db: [1, 2, 3],
            stored: [1, 2, 3],
            fetch,
        });

        await client.listSessions();
        // Both inactive sessions (2 and 3) have been checked; because the loop
        // is sequential, session 2's 401-triggered deletion is already done.
        await whenKeyRequests(2);

        // Session 2 was rejected with 401 -> removed. Session 3 answered 200 and
        // session 1 is still active -> both kept.
        expect(await sessionDb.get(2)).toBeUndefined();
        expect(await sessionDb.get(3)).toBeDefined();
        expect(await sessionDb.get(1)).toBeDefined();
        expect(keyUids).toContain("uid-2");
        expect(keyUids).toContain("uid-3");
        // In the background, so under the default policy
        const keyRequestCall = fetch.mock.calls.find(([request]) =>
            request.url.includes("/key"),
        );
        expect(keyRequestCall?.[0].method).toBe("get");
        expect(keyRequestCall?.[1]).toBeUndefined();
    });

    it("does not touch DB sessions that are still active on the network", async () => {
        const { fetch, keyUids } = makeCleanupFetch({ network: [1, 2] });
        const { client, sessionDb } = await setupClient({
            db: [1, 2],
            stored: [1, 2],
            fetch,
        });

        await client.listSessions();

        expect(await sessionDb.get(1)).toBeDefined();
        expect(await sessionDb.get(2)).toBeDefined();
        // Nothing was missing, so cleanup makes no key requests.
        expect(keyUids).toHaveLength(0);
    });
});
