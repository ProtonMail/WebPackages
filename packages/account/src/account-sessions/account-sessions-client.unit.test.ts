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
    const sessionStore = new SessionDb();
    for (const id of opts.db) {
        await sessionStore.save(makeDbDto(id));
    }
    const client = new AccountSessionsClient({
        fetch: opts.fetch as unknown as typeof window.fetch,
        accountSessionsCookie: makeCookie(opts.stored),
        sessionStore,
    });
    return { client, sessionStore };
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

        expect(getLocalIds(await client.list())).toEqual([1]);
    });
});

describe("list", () => {
    it.each([
        ["saved and in the iaas cookie", [1, 2], [1, 2]],
        ["only in the iaas cookie", [1], [1, 2]],
        ["only saved", [1, 2], [1]],
    ])(
        "returns the API's sessions this app knows, %s",
        async (_, db, stored) => {
            const fetch = makeFetch({ network: [1, 2, 3] });
            const { client } = await setupClient({ db, stored, fetch });

            expect(await client.list()).toEqual([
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

        expect(getLocalIds(await client.list())).toEqual([1]);
    });

    it("doesn't ask the API without local sessions", async () => {
        const fetch = makeFetch({ network: [1] });
        const { client } = await setupClient({ db: [], fetch });

        expect(await client.list()).toEqual([]);
        expect(fetch).not.toHaveBeenCalled();
    });

    it("returns an empty list when the network request fails", async () => {
        const fetch = makeFetch({ network: [1], listStatus: 500 });
        const { client } = await setupClient({ db: [1], stored: [1], fetch });

        expect(await client.list()).toEqual([]);
    });

    it("returns an empty list when the network body is not an array", async () => {
        const fetch = makeFetch({ listBody: "{}", listStatus: 200 });
        const { client } = await setupClient({ db: [1], stored: [1], fetch });

        expect(await client.list()).toEqual([]);
    });
});

describe("list caching", () => {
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

            const first = await client.list();
            const second = await client.list();

            expect(listCallCount(fetch)).toBe(1);
            expect(second).toBe(first);
        },
    );

    it("hits the network again when local sessions change", async () => {
        const fetch = makeFetch({ network: [1, 2, 3] });
        const { client, sessionStore } = await setupClient({
            db: [1, 2],
            stored: [1, 2],
            fetch,
        });

        const first = await client.list();
        expect(getLocalIds(first)).toEqual([1, 2]);

        // A new local session appears, so the cache key no longer matches.
        await sessionStore.save(makeDbDto(3));
        const second = await client.list();

        expect(listCallCount(fetch)).toBe(2);
        expect(getLocalIds(second)).toEqual([1, 2, 3]);
    });

    it("hits the network again after it failed, without cleaning up", async () => {
        const fetch = makeFetch({ network: [1], listStatus: 500 });
        const { client } = await setupClient({ db: [1], fetch });

        await client.list();
        await client.list();

        // Only the list requests: no session key is checked
        expect(fetch).toHaveBeenCalledTimes(2);
    });
});

describe("list cleanup of inactive sessions", () => {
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
     * Cleanup runs as a fire-and-forget task inside list, so there is no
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
        const { client, sessionStore } = await setupClient({
            db: [1, 2, 3],
            stored: [1, 2, 3],
            fetch,
        });

        await client.list();
        // Both inactive sessions (2 and 3) have been checked; because the loop
        // is sequential, session 2's 401-triggered deletion is already done.
        await whenKeyRequests(2);

        // Session 2 was rejected with 401 -> removed. Session 3 answered 200 and
        // session 1 is still active -> both kept.
        expect(await sessionStore.get(2)).toBeUndefined();
        expect(await sessionStore.get(3)).toBeDefined();
        expect(await sessionStore.get(1)).toBeDefined();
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
        const { client, sessionStore } = await setupClient({
            db: [1, 2],
            stored: [1, 2],
            fetch,
        });

        await client.list();

        expect(await sessionStore.get(1)).toBeDefined();
        expect(await sessionStore.get(2)).toBeDefined();
        // Nothing was missing, so cleanup makes no key requests.
        expect(keyUids).toHaveLength(0);
    });
});

describe("listSaved", () => {
    it("lists the saved sessions without their secrets, the last used first, without the API", async () => {
        const fetch = makeFetch({ network: [1, 2] });
        const sessionStore = new SessionDb();
        await sessionStore.save(makeDbDto(1, 1000, 100));
        await sessionStore.save(makeDbDto(2, 2000, 200));
        const client = new AccountSessionsClient({
            fetch: fetch as unknown as typeof window.fetch,
            accountSessionsCookie: makeCookie(),
            sessionStore,
        });

        expect(await client.listSaved()).toEqual(
            [2, 1].map((localId) => ({
                localId,
                uid: `uid-${localId}`,
                userId: `user-${localId}`,
                persistent: true,
                trusted: true,
                accessTypeMask: 0,
                source: 0,
                persistedAt: localId * 100,
            })),
        );
        expect(fetch).not.toHaveBeenCalled();
    });
});

describe("checkSaved", () => {
    /** The client key requests of `uids`: 401 for `refused`, no answer for `offline`, 200 otherwise */
    const makeKeyFetch = ({
        refused = [],
        offline = [],
        onRequest,
    }: {
        refused?: string[];
        offline?: string[];
        onRequest?: (uid: string) => Promise<void>;
    }) =>
        vi.fn(async (request: Request) => {
            const uid = request.headers.get("x-pm-uid") ?? "";
            await onRequest?.(uid);
            if (offline.includes(uid)) {
                throw new TypeError("Failed to fetch");
            }
            return new Response(JSON.stringify({ ClientKey: "key" }), {
                status: refused.includes(uid) ? 401 : 200,
            });
        });

    const setup = async (fetch: ReturnType<typeof makeKeyFetch>) => {
        const sessionStore = new SessionDb();
        for (const localId of [1, 2, 3]) {
            await sessionStore.save(makeDbDto(localId, localId * 1000));
        }
        const client = new AccountSessionsClient({
            fetch: fetch as unknown as typeof window.fetch,
            accountSessionsCookie: makeCookie(),
            sessionStore,
        });
        return { client, sessionStore };
    };

    it("forgets the sessions the API refuses, keeps the ones it doesn't answer about, and lists the rest", async () => {
        const fetch = makeKeyFetch({ refused: ["uid-2"], offline: ["uid-1"] });
        const { client, sessionStore } = await setup(fetch);

        const kept = await client.checkSaved();

        expect(kept.map(({ localId }) => localId)).toEqual([3, 1]);
        expect(
            (await sessionStore.getAll())
                .map(({ data }) => data.localId)
                .sort((a, b) => a - b),
        ).toEqual([1, 3]);
        // One after the other, the last used first
        expect(
            fetch.mock.calls.map(([request]) =>
                request.headers.get("x-pm-uid"),
            ),
        ).toEqual(["uid-3", "uid-2", "uid-1"]);
    });

    it("keeps a session saved at the local id of a refused one since", async () => {
        const sessionStore = new SessionDb();
        const fetch = makeKeyFetch({
            refused: ["uid-2"],
            // e.g. another tab saves a new session there meanwhile
            onRequest: async (uid) => {
                if (uid === "uid-2") {
                    await sessionStore.save({
                        ...makeDbDto(2),
                        data: { ...makeDbDto(2).data, uid: "new-uid" },
                    });
                }
            },
        });
        await sessionStore.save(makeDbDto(2));
        const client = new AccountSessionsClient({
            fetch: fetch as unknown as typeof window.fetch,
            accountSessionsCookie: makeCookie(),
            sessionStore,
        });

        expect(await client.checkSaved()).toEqual([]);
        expect((await sessionStore.get(2))?.data.uid).toBe("new-uid");
    });
});

describe("mayHaveSessions", () => {
    it.each([
        ["account's cookie lists one", [3], [], true],
        ["one is saved and there's no cookie", undefined, [1], true],
        ["one is saved and the cookie lists none", [], [1], true],
        ["the cookie lists none and none is saved", [], [], false],
        ["there's no cookie and none is saved", undefined, [], false],
    ])("says %s, without the API", async (_, stored, db, expected) => {
        const fetch = makeFetch({ network: [] });
        const { client } = await setupClient({ db, stored, fetch });

        expect(await client.mayHaveSessions()).toBe(expected);
        expect(fetch).not.toHaveBeenCalled();
    });
});
