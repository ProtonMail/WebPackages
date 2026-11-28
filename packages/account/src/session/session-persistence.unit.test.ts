import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import "fake-indexeddb/auto";
import { ServiceType } from "@protontech/fetch/policy.ts";
import {
    SessionPersistence,
    SessionError,
    SessionAuthError,
    SessionErrorCode,
} from "./session-persistence.ts";
import { SessionDb } from "./session-db.ts";
import { SessionMem } from "./session-mem.ts";
import { generateClientKey, getClientKey } from "./client-key.ts";
import { encryptBlob, decryptBlob } from "./session-blob-crypto.ts";
import { captureRejection, FakeRequest, makeDbDto } from "../test-helpers.ts";

// The crypto helpers have their own concerns; SessionPersistence is only
// responsible for orchestration and error handling, so stub them out.
vi.mock("./client-key.ts", () => ({
    generateClientKey: vi.fn(),
    getClientKey: vi.fn(),
}));
vi.mock("./session-blob-crypto.ts", () => ({
    encryptBlob: vi.fn(),
    decryptBlob: vi.fn(),
}));

/** In-memory replacement for the secure session storage backing SessionMem. */
function makeMemStore() {
    const map = new Map<string, string>();
    return {
        getItem: vi.fn((key: string): Promise<string | null> =>
            Promise.resolve(map.get(key) ?? null),
        ),
        setItem: vi.fn((key: string, data: string): Promise<void> => {
            map.set(key, data);
            return Promise.resolve();
        }),
        clearItem: vi.fn((key: string): Promise<void> => {
            map.delete(key);
            return Promise.resolve();
        }),
    };
}

function jsonResponse(status: number, body?: unknown): Promise<Response> {
    return Promise.resolve(
        new Response(body === undefined ? null : JSON.stringify(body), {
            status,
        }),
    );
}

function setup(fetchImpl?: (request: Request) => Promise<Response>) {
    const sessionDb = new SessionDb();
    const sessionMem = new SessionMem(makeMemStore());
    const fetch = vi.fn<
        (request: Request, init?: unknown) => Promise<Response>
    >(fetchImpl ?? (() => jsonResponse(200)));
    const persistence = new SessionPersistence({
        fetch: fetch as unknown as typeof window.fetch,
        sessionDb,
        sessionMem,
    });
    return { persistence, sessionDb, sessionMem, fetch };
}

beforeEach(() => {
    indexedDB = new IDBFactory();
    vi.stubGlobal("Request", FakeRequest);

    vi.mocked(generateClientKey).mockResolvedValue({
        serializedData: "serialized-client-key",
        key: {} as CryptoKey,
    });
    vi.mocked(getClientKey).mockResolvedValue({} as CryptoKey);
    vi.mocked(encryptBlob).mockResolvedValue(new Uint8Array([9, 9, 9]));
    vi.mocked(decryptBlob).mockResolvedValue("decrypted-key-password");
});

afterEach(() => {
    vi.unstubAllGlobals();
    vi.clearAllMocks();
});

describe("SessionError naming", () => {
    it("reports the concrete subclass name", () => {
        const base = new SessionError(
            SessionErrorCode.Network,
            null,
            0,
            null,
            null,
        );
        const auth = new SessionAuthError(
            SessionErrorCode.SessionExpired,
            null,
            401,
            null,
            null,
        );

        expect(base.name).toBe("SessionError");
        expect(auth.name).toBe("SessionAuthError");
        expect(auth).toBeInstanceOf(SessionError);
    });
});

describe("getSession from the API", () => {
    it("unlocks the saved session with the API's client key", async () => {
        const { persistence, sessionDb, fetch } = setup(() =>
            jsonResponse(200, { ClientKey: "network-client-key" }),
        );
        await sessionDb.save(makeDbDto(1));

        expect(await persistence.getSession(1)).toEqual({
            localId: 1,
            uid: "uid-1",
            userId: "user-1",
            persistent: true,
            trusted: true,
            accessTypeMask: 0,
            keyPassword: "decrypted-key-password",
            clientKey: "network-client-key",
        });
        // The uid is forwarded to the key endpoint.
        const request = fetch.mock.calls[0]?.[0];
        expect(request?.url).toContain("/auth/v4/sessions/local/key");
        expect(request?.headers.get("x-pm-uid")).toBe("uid-1");
        expect(fetch.mock.calls[0]?.[1]).toEqual({
            policy: { service: ServiceType.Interactive },
        });
    });

    it("deletes the session and throws SessionExpired on 401", async () => {
        const { persistence, sessionDb } = setup(() => jsonResponse(401));
        await sessionDb.save(makeDbDto(1));

        const error = await captureRejection(persistence.getSession(1));
        expect(error).toBeInstanceOf(SessionAuthError);
        expect((error as SessionError).code).toBe(
            SessionErrorCode.SessionExpired,
        );
        expect(await sessionDb.get(1)).toBeUndefined();
    });

    it("throws a Network error on a non-200 response", async () => {
        const { persistence, sessionDb } = setup(() => jsonResponse(500, {}));
        await sessionDb.save(makeDbDto(1));

        const error = await captureRejection(persistence.getSession(1));
        expect(error).toBeInstanceOf(SessionError);
        expect((error as SessionError).code).toBe(SessionErrorCode.Network);
    });

    it("throws a Network error when the ClientKey is missing", async () => {
        const { persistence, sessionDb } = setup(() => jsonResponse(200, {}));
        await sessionDb.save(makeDbDto(1));

        const error = await captureRejection(persistence.getSession(1));
        expect(error).toBeInstanceOf(SessionError);
        expect((error as SessionError).code).toBe(SessionErrorCode.Network);
    });

    it("deletes the session and throws Decryption when decryption fails", async () => {
        const { persistence, sessionDb } = setup(() =>
            jsonResponse(200, { ClientKey: "network-client-key" }),
        );
        vi.mocked(decryptBlob).mockRejectedValueOnce(new Error("bad key"));
        await sessionDb.save(makeDbDto(1));

        const error = await captureRejection(persistence.getSession(1));
        expect(error).toBeInstanceOf(SessionAuthError);
        expect((error as SessionError).code).toBe(SessionErrorCode.Decryption);
        expect(await sessionDb.get(1)).toBeUndefined();
    });
});

describe("getValidSession", () => {
    it("returns the stored session the API still accepts", async () => {
        const { persistence, sessionDb, fetch } = setup(() =>
            jsonResponse(200, { ClientKey: "network-client-key" }),
        );
        await sessionDb.save(makeDbDto(1));

        const result = await persistence.getValidSession(1);

        expect(result?.uid).toBe("uid-1");
        expect(result?.clientKey).toBe("network-client-key");
        expect(fetch).toHaveBeenCalledTimes(1);
    });

    it("returns undefined when there's no session", async () => {
        const { persistence, fetch } = setup();

        expect(await persistence.getValidSession(1)).toBeUndefined();
        expect(fetch).not.toHaveBeenCalled();
    });

    it.each([401, 500])(
        "returns undefined when the API answers %i",
        async (status) => {
            const { persistence, sessionDb } = setup(() =>
                jsonResponse(status, {}),
            );
            await sessionDb.save(makeDbDto(1));

            expect(await persistence.getValidSession(1)).toBeUndefined();
        },
    );
});

describe("getPreferredLocalIds", () => {
    /** Sessions 1, 2 and 3, with 2 the last used and 3 the least */
    const setupSessions = async () => {
        const result = setup();
        const save = (localId: number, usedAt: number) =>
            result.sessionDb.save(makeDbDto(localId, usedAt));
        await save(1, 2000);
        await save(2, 3000);
        await save(3, 1000);
        return result;
    };

    it("lists the saved sessions, the last used first", async () => {
        const { persistence } = await setupSessions();

        expect(await persistence.getPreferredLocalIds()).toEqual([2, 1, 3]);
    });

    it.each([
        ["puts this tab's session first", 3, [3, 2, 1]],
        ["ignores this tab's session when it's no longer saved", 9, [2, 1, 3]],
    ])("%s", async (_, tabLocalId, localIds) => {
        const { persistence, sessionMem } = await setupSessions();
        await sessionMem.save({
            localId: tabLocalId,
            keyPassword: "kp",
            clientKey: "ck",
        });

        expect(await persistence.getPreferredLocalIds()).toEqual(localIds);
    });
});

describe("revokeSession", () => {
    it("logs out only that session, ignoring failures", async () => {
        const { persistence, fetch } = setup(() =>
            Promise.reject(new Error("offline")),
        );

        await persistence.revokeSession("uid-1");

        const request = fetch.mock.calls[0]?.[0];
        expect(request?.method).toBe("DELETE");
        expect(request?.url).toBe("/core/v4/auth?Child=1");
        expect(request?.headers.get("x-pm-uid")).toBe("uid-1");
        // With the session's cookies, under the default policy
        expect(request?.headers.has("authorization")).toBe(false);
        expect(fetch.mock.calls[0]?.[1]).toBeUndefined();
    });
});

describe("saveSession", () => {
    const params = {
        localId: 1,
        uid: "uid-1",
        userId: "user-1",
        persistent: true,
        trusted: false,
        accessTypeMask: 1,
        keyPassword: "the-key-password",
    };

    it("persists the session to the DB and memory on success", async () => {
        const { persistence, sessionDb, sessionMem, fetch } = setup(() =>
            jsonResponse(200, {}),
        );

        const result = await persistence.saveSession(params);

        expect(result.keyPassword).toBe("the-key-password");
        expect(result.clientKey).toBe("serialized-client-key");
        expect(await sessionDb.get(1)).toBeDefined();
        expect(await sessionMem.get(1)).toMatchObject({
            localId: 1,
            keyPassword: "the-key-password",
            clientKey: "serialized-client-key",
        });
        const request = fetch.mock.calls[0]?.[0];
        expect(request?.method).toBe("put");
        expect(request?.headers.get("x-pm-uid")).toBe("uid-1");
    });

    describe("over a saved session", () => {
        const getRequests = (fetch: ReturnType<typeof setup>["fetch"]) =>
            fetch.mock.calls.map(
                ([request]) =>
                    `${request.method} ${request.url} ${request.headers.get("x-pm-uid")}`,
            );

        it("revokes the session it replaces, once the new one is saved", async () => {
            const { persistence, sessionDb, fetch } = setup(() =>
                jsonResponse(200, {}),
            );
            await sessionDb.save(makeDbDto(1));

            await persistence.saveSession({ ...params, uid: "new-uid" });

            expect(getRequests(fetch)).toEqual([
                "put /auth/v4/sessions/local/key new-uid",
                "DELETE /core/v4/auth?Child=1 uid-1",
            ]);
            expect((await sessionDb.get(1))?.data.uid).toBe("new-uid");
        });

        it("doesn't revoke the session it saves again", async () => {
            const { persistence, sessionDb, fetch } = setup(() =>
                jsonResponse(200, {}),
            );
            await sessionDb.save(makeDbDto(1));

            await persistence.saveSession(params);

            expect(getRequests(fetch)).toEqual([
                "put /auth/v4/sessions/local/key uid-1",
            ]);
        });

        it("keeps the saved session when the new one can't be saved", async () => {
            const { persistence, sessionDb, fetch } = setup(() =>
                jsonResponse(500, {}),
            );
            await sessionDb.save(makeDbDto(1));

            await expect(
                persistence.saveSession({ ...params, uid: "new-uid" }),
            ).rejects.toBeInstanceOf(SessionError);

            expect(getRequests(fetch)).toEqual([
                "put /auth/v4/sessions/local/key new-uid",
            ]);
            expect((await sessionDb.get(1))?.data.uid).toBe("uid-1");
        });
    });

    it("persists the access type with the session", async () => {
        const { persistence, sessionDb } = setup(() => jsonResponse(200, {}));

        await persistence.saveSession(params);

        expect((await sessionDb.get(1))?.data.accessTypeMask).toBe(1);
    });

    it("throws a Network error when the request rejects", async () => {
        const { persistence } = setup(() =>
            Promise.reject(new Error("offline")),
        );

        const error = await captureRejection(persistence.saveSession(params));
        expect(error).toBeInstanceOf(SessionError);
        expect((error as SessionError).code).toBe(SessionErrorCode.Network);
    });

    it("throws SessionExpired on 401", async () => {
        const { persistence } = setup(() => jsonResponse(401, {}));

        const error = await captureRejection(persistence.saveSession(params));
        expect(error).toBeInstanceOf(SessionAuthError);
        expect((error as SessionError).code).toBe(
            SessionErrorCode.SessionExpired,
        );
    });

    it("throws a Network error with the API's error on other non-200 responses", async () => {
        const { persistence } = setup(() =>
            jsonResponse(500, { Error: "boom" }),
        );

        const error = await captureRejection(persistence.saveSession(params));
        expect(error).toBeInstanceOf(SessionError);
        expect((error as SessionError).code).toBe(SessionErrorCode.Network);
        expect((error as SessionError).json).toEqual({ Error: "boom" });
    });
});

describe("getSession", () => {
    it("returns the memory session without hitting the network", async () => {
        const { persistence, sessionDb, sessionMem, fetch } = setup();
        await sessionDb.save(makeDbDto(1));
        await sessionMem.save({
            localId: 1,
            keyPassword: "kp",
            clientKey: "ck",
        });

        const result = await persistence.getSession(1);

        expect(result).toMatchObject({
            localId: 1,
            uid: "uid-1",
            keyPassword: "kp",
            clientKey: "ck",
        });
        expect(fetch).not.toHaveBeenCalled();
    });

    it("doesn't use the memory session once it's no longer saved", async () => {
        const { persistence, sessionMem } = setup();
        await sessionMem.save({
            localId: 1,
            keyPassword: "kp",
            clientKey: "ck",
        });

        const error = await captureRejection(persistence.getSession(1));
        expect((error as SessionError).code).toBe(
            SessionErrorCode.SessionNotFound,
        );
    });

    it("falls back to storage for a known localId and caches it in memory", async () => {
        const { persistence, sessionDb, sessionMem } = setup(() =>
            jsonResponse(200, { ClientKey: "network-client-key" }),
        );
        await sessionDb.save(makeDbDto(1));

        const result = await persistence.getSession(1);

        expect(result.keyPassword).toBe("decrypted-key-password");
        // useSession stored it in memory for next time.
        expect(await sessionMem.get(1)).toMatchObject({ localId: 1 });
    });

    it("throws SessionNotFound when there is no session anywhere", async () => {
        const { persistence } = setup();

        const error = await captureRejection(persistence.getSession(1));
        expect(error).toBeInstanceOf(SessionAuthError);
        expect((error as SessionError).code).toBe(
            SessionErrorCode.SessionNotFound,
        );
    });
});

describe("signOutSession", () => {
    it("returns 'fail' when the session is not in the DB", async () => {
        const { persistence, fetch } = setup();

        expect(
            await persistence.signOutSession({ localId: 99, type: "signOut" }),
        ).toBe("fail");
        expect(fetch).not.toHaveBeenCalled();
    });

    it("clears local state and returns 'ok' when the server accepts a signOut", async () => {
        const { persistence, sessionDb, sessionMem, fetch } = setup(() =>
            jsonResponse(200),
        );
        await sessionDb.save(makeDbDto(1));
        await sessionMem.save({
            localId: 1,
            keyPassword: "kp",
            clientKey: "ck",
        });

        expect(
            await persistence.signOutSession({ localId: 1, type: "signOut" }),
        ).toBe("ok");
        expect(await sessionDb.get(1)).toBeUndefined();
        expect(await sessionMem.get(1)).toBeUndefined();
        const request = fetch.mock.calls[0]?.[0];
        expect(request?.method).toBe("DELETE");
        expect(request?.headers.get("x-pm-uid")).toBe("uid-1");
        expect(fetch.mock.calls[0]?.[1]).toEqual({
            policy: { retry: { maxRetries: 0 } },
        });
    });

    it("clears local state without a network call for an unauthorized sign-out", async () => {
        const { persistence, sessionDb, sessionMem, fetch } = setup();
        await sessionDb.save(makeDbDto(1));
        await sessionMem.save({
            localId: 1,
            keyPassword: "kp",
            clientKey: "ck",
        });

        expect(
            await persistence.signOutSession({
                localId: 1,
                type: "unauthorized",
            }),
        ).toBe("ok");
        expect(await sessionDb.get(1)).toBeUndefined();
        expect(await sessionMem.get(1)).toBeUndefined();
        expect(fetch).not.toHaveBeenCalled();
    });

    it("returns 'ok' on a non-200 signOut response once local state is removed", async () => {
        const { persistence, sessionDb } = setup(() => jsonResponse(500));
        await sessionDb.save(makeDbDto(1));

        // The server revocation is best-effort; the session is already gone
        // locally, which is what consumers care about.
        expect(
            await persistence.signOutSession({ localId: 1, type: "signOut" }),
        ).toBe("ok");
        expect(await sessionDb.get(1)).toBeUndefined();
    });

    it("returns 'ok' even when the signOut request throws", async () => {
        const { persistence, sessionDb } = setup(() =>
            Promise.reject(new Error("offline")),
        );
        await sessionDb.save(makeDbDto(1));

        // A network failure on the best-effort revocation must not report the
        // sign-out as failed once local teardown has completed.
        expect(
            await persistence.signOutSession({ localId: 1, type: "signOut" }),
        ).toBe("ok");
        expect(await sessionDb.get(1)).toBeUndefined();
    });
});
