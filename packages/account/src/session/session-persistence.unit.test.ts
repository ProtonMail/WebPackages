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
import { SessionSource } from "./session-source.ts";
import { TabSessionCache } from "./tab-session-cache.ts";
import { generateClientKey, importClientKey } from "./client-key.ts";
import {
    encryptKeyPassword,
    decryptKeyPassword,
} from "./key-password-crypto.ts";
import { captureRejection, FakeRequest, makeDbDto } from "../test-helpers.ts";

// The crypto helpers have their own concerns; SessionPersistence is only
// responsible for orchestration and error handling, so stub them out.
vi.mock("./client-key.ts", () => ({
    generateClientKey: vi.fn(),
    importClientKey: vi.fn(),
}));
vi.mock("./key-password-crypto.ts", () => ({
    encryptKeyPassword: vi.fn(),
    decryptKeyPassword: vi.fn(),
}));

/** In-memory replacement for the secure session storage backing TabSessionCache. */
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
        removeItem: vi.fn((key: string): Promise<void> => {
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
    const sessionStore = new SessionDb();
    const tabSessionCache = new TabSessionCache(makeMemStore());
    const fetch = vi.fn<
        (request: Request, init?: unknown) => Promise<Response>
    >(fetchImpl ?? (() => jsonResponse(200)));
    const persistence = new SessionPersistence({
        fetch: fetch as unknown as typeof window.fetch,
        sessionStore,
        tabSessionCache,
    });
    return { persistence, sessionStore, tabSessionCache, fetch };
}

beforeEach(() => {
    indexedDB = new IDBFactory();
    vi.stubGlobal("Request", FakeRequest);

    vi.mocked(generateClientKey).mockResolvedValue({
        serializedData: "serialized-client-key",
        key: {} as CryptoKey,
    });
    vi.mocked(importClientKey).mockResolvedValue({} as CryptoKey);
    vi.mocked(encryptKeyPassword).mockResolvedValue(new Uint8Array([9, 9, 9]));
    vi.mocked(decryptKeyPassword).mockResolvedValue("decrypted-key-password");
});

afterEach(() => {
    vi.unstubAllGlobals();
    vi.clearAllMocks();
});

describe("SessionError naming", () => {
    it("reports the concrete subclass name", () => {
        const base = new SessionError({ code: SessionErrorCode.Network });
        const auth = new SessionAuthError({
            code: SessionErrorCode.SessionExpired,
            status: 401,
        });

        expect(base.name).toBe("SessionError");
        expect(auth.name).toBe("SessionAuthError");
        expect(auth).toBeInstanceOf(SessionError);
    });
});

/** A saved session signed in with SAML, to tell its source from the default */
const makeSamlDbDto = (localId: number) => ({
    ...makeDbDto(localId),
    data: { ...makeDbDto(localId).data, source: SessionSource.Saml },
});

describe("restoreSession from the API", () => {
    it("unlocks the saved session with the API's client key", async () => {
        const { persistence, sessionStore, fetch } = setup(() =>
            jsonResponse(200, { ClientKey: "network-client-key" }),
        );
        await sessionStore.save(makeSamlDbDto(1));

        expect(await persistence.restoreSession(1)).toEqual({
            localId: 1,
            uid: "uid-1",
            userId: "user-1",
            persistent: true,
            trusted: true,
            accessTypeMask: 0,
            source: SessionSource.Saml,
            keyPassword: "decrypted-key-password",
            clientKey: "network-client-key",
            persistedAt: 500,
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
        const { persistence, sessionStore } = setup(() => jsonResponse(401));
        await sessionStore.save(makeDbDto(1));
        const removed = vi.fn();
        sessionStore.on("removed", removed);

        const error = await captureRejection(persistence.restoreSession(1));
        expect(removed).toHaveBeenCalledExactlyOnceWith(
            expect.objectContaining({ localId: 1, reason: "unauthorized" }),
        );
        expect(error).toBeInstanceOf(SessionAuthError);
        expect((error as SessionError).code).toBe(
            SessionErrorCode.SessionExpired,
        );
        expect((error as SessionError).localId).toBe(1);
        expect(await sessionStore.get(1)).toBeUndefined();
    });

    it("throws a Network error on a non-200 response", async () => {
        const { persistence, sessionStore } = setup(() =>
            jsonResponse(500, {}),
        );
        await sessionStore.save(makeDbDto(1));

        const error = await captureRejection(persistence.restoreSession(1));
        expect(error).toBeInstanceOf(SessionError);
        expect((error as SessionError).code).toBe(SessionErrorCode.Network);
    });

    it("throws a Network error without a response, e.g. offline, and keeps the session", async () => {
        const offline = new TypeError("Failed to fetch");
        const { persistence, sessionStore } = setup(() =>
            Promise.reject(offline),
        );
        await sessionStore.save(makeDbDto(1));

        const error = await captureRejection(persistence.restoreSession(1));
        expect(error).toBeInstanceOf(SessionError);
        expect(error).toMatchObject({
            code: SessionErrorCode.Network,
            localId: 1,
            status: 0,
            cause: offline,
        });
        expect(await sessionStore.get(1)).toBeDefined();
    });

    it("throws a Network error when the ClientKey is missing", async () => {
        const { persistence, sessionStore } = setup(() =>
            jsonResponse(200, {}),
        );
        await sessionStore.save(makeDbDto(1));

        const error = await captureRejection(persistence.restoreSession(1));
        expect(error).toBeInstanceOf(SessionError);
        expect((error as SessionError).code).toBe(SessionErrorCode.Network);
    });

    it("revokes and deletes the session, and throws Decryption, when decryption fails", async () => {
        const { persistence, sessionStore, fetch } = setup(() =>
            jsonResponse(200, { ClientKey: "network-client-key" }),
        );
        vi.mocked(decryptKeyPassword).mockRejectedValueOnce(
            new Error("bad key"),
        );
        await sessionStore.save(makeDbDto(1));

        const error = await captureRejection(persistence.restoreSession(1));
        expect(error).toBeInstanceOf(SessionAuthError);
        expect((error as SessionError).code).toBe(SessionErrorCode.Decryption);
        expect((error as SessionError).localId).toBe(1);
        expect((error as SessionError).cause).toEqual(new Error("bad key"));
        expect(await sessionStore.get(1)).toBeUndefined();
        const revoke = fetch.mock.calls[1]?.[0];
        expect(revoke?.method).toBe("DELETE");
        expect(revoke?.url).toBe("/core/v4/auth?Child=1");
        expect(revoke?.headers.get("x-pm-uid")).toBe("uid-1");
    });
});

describe("checkSession", () => {
    it("returns the stored session the API still accepts", async () => {
        const { persistence, sessionStore, fetch } = setup(() =>
            jsonResponse(200, { ClientKey: "network-client-key" }),
        );
        await sessionStore.save(makeDbDto(1));

        const result = await persistence.checkSession(1);

        expect(result?.uid).toBe("uid-1");
        expect(result?.clientKey).toBe("network-client-key");
        expect(fetch).toHaveBeenCalledTimes(1);
    });

    it("returns undefined when there's no session", async () => {
        const { persistence, fetch } = setup();

        expect(await persistence.checkSession(1)).toBeUndefined();
        expect(fetch).not.toHaveBeenCalled();
    });

    it.each([401, 500])(
        "returns undefined when the API answers %i",
        async (status) => {
            const { persistence, sessionStore } = setup(() =>
                jsonResponse(status, {}),
            );
            await sessionStore.save(makeDbDto(1));

            expect(await persistence.checkSession(1)).toBeUndefined();
        },
    );
});

describe("listSavedLocalIds", () => {
    /** Sessions 1, 2 and 3, with 2 the last used and 3 the least */
    const setupSessions = async () => {
        const result = setup();
        const save = (localId: number, usedAt: number) =>
            result.sessionStore.save(makeDbDto(localId, usedAt));
        await save(1, 2000);
        await save(2, 3000);
        await save(3, 1000);
        return result;
    };

    it("lists the saved sessions, the last used first", async () => {
        const { persistence } = await setupSessions();

        expect(await persistence.listSavedLocalIds()).toEqual([2, 1, 3]);
    });

    it.each([
        ["puts this tab's session first", 3, [3, 2, 1]],
        ["ignores this tab's session when it's no longer saved", 9, [2, 1, 3]],
    ])("%s", async (_, tabLocalId, localIds) => {
        const { persistence, tabSessionCache } = await setupSessions();
        await tabSessionCache.save({
            localId: tabLocalId,
            clientKey: "ck",
        });

        expect(await persistence.listSavedLocalIds()).toEqual(localIds);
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
        source: SessionSource.Saml,
        keyPassword: "the-key-password",
    };

    it("persists the session to the DB and memory on success", async () => {
        const { persistence, sessionStore, tabSessionCache, fetch } = setup(
            () => jsonResponse(200, {}),
        );

        const result = await persistence.saveSession(params);

        expect(result.keyPassword).toBe("the-key-password");
        expect(result.clientKey).toBe("serialized-client-key");
        expect(result.source).toBe(SessionSource.Saml);
        expect((await sessionStore.get(1))?.data).toMatchObject({
            accessTypeMask: 1,
            source: SessionSource.Saml,
        });
        // Only what decrypts the rest from the saved session
        expect(await tabSessionCache.get(1)).toEqual({
            localId: 1,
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
            const { persistence, sessionStore, fetch } = setup(() =>
                jsonResponse(200, {}),
            );
            await sessionStore.save(makeDbDto(1));

            await persistence.saveSession({ ...params, uid: "new-uid" });

            expect(getRequests(fetch)).toEqual([
                "put /auth/v4/sessions/local/key new-uid",
                "DELETE /core/v4/auth?Child=1 uid-1",
            ]);
            expect((await sessionStore.get(1))?.data.uid).toBe("new-uid");
        });

        it("doesn't revoke the session it saves again", async () => {
            const { persistence, sessionStore, fetch } = setup(() =>
                jsonResponse(200, {}),
            );
            await sessionStore.save(makeDbDto(1));

            await persistence.saveSession(params);

            expect(getRequests(fetch)).toEqual([
                "put /auth/v4/sessions/local/key uid-1",
            ]);
        });

        it("keeps the saved session when the new one can't be saved", async () => {
            const { persistence, sessionStore, fetch } = setup(() =>
                jsonResponse(500, {}),
            );
            await sessionStore.save(makeDbDto(1));

            await expect(
                persistence.saveSession({ ...params, uid: "new-uid" }),
            ).rejects.toBeInstanceOf(SessionError);

            expect(getRequests(fetch)).toEqual([
                "put /auth/v4/sessions/local/key new-uid",
            ]);
            expect((await sessionStore.get(1))?.data.uid).toBe("uid-1");
        });
    });

    it("persists the access type with the session", async () => {
        const { persistence, sessionStore } = setup(() =>
            jsonResponse(200, {}),
        );

        await persistence.saveSession(params);

        expect((await sessionStore.get(1))?.data.accessTypeMask).toBe(1);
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

describe("restoreSession", () => {
    it("returns the memory session without hitting the network", async () => {
        const { persistence, sessionStore, tabSessionCache, fetch } = setup();
        await sessionStore.save(makeSamlDbDto(1));
        await tabSessionCache.save({
            localId: 1,
            clientKey: "ck",
        });

        const result = await persistence.restoreSession(1);

        expect(result).toMatchObject({
            localId: 1,
            uid: "uid-1",
            source: SessionSource.Saml,
            keyPassword: "decrypted-key-password",
            clientKey: "ck",
        });
        // Decrypted with the tab's client key
        expect(importClientKey).toHaveBeenCalledWith("ck");
        expect(fetch).not.toHaveBeenCalled();
    });

    it("asks the API for the client key when the tab's no longer decrypts the session, e.g. another tab saved it again", async () => {
        const { persistence, sessionStore, tabSessionCache, fetch } = setup(
            () => jsonResponse(200, { ClientKey: "network-client-key" }),
        );
        await sessionStore.save(makeSamlDbDto(1));
        await tabSessionCache.save({ localId: 1, clientKey: "ck" });
        vi.mocked(decryptKeyPassword).mockRejectedValueOnce(
            new Error("OperationError"),
        );

        const result = await persistence.restoreSession(1);

        expect(result).toMatchObject({
            keyPassword: "decrypted-key-password",
            clientKey: "network-client-key",
        });
        expect(fetch).toHaveBeenCalledOnce();
        expect(await tabSessionCache.get(1)).toEqual({
            localId: 1,
            clientKey: "network-client-key",
        });
    });

    it("doesn't use the memory session once it's no longer saved", async () => {
        const { persistence, tabSessionCache } = setup();
        await tabSessionCache.save({
            localId: 1,
            clientKey: "ck",
        });

        const error = await captureRejection(persistence.restoreSession(1));
        expect((error as SessionError).code).toBe(
            SessionErrorCode.SessionNotFound,
        );
    });

    it("falls back to storage for a known localId and caches it in memory", async () => {
        const { persistence, sessionStore, tabSessionCache } = setup(() =>
            jsonResponse(200, { ClientKey: "network-client-key" }),
        );
        await sessionStore.save(makeDbDto(1));

        const result = await persistence.restoreSession(1);

        expect(result.keyPassword).toBe("decrypted-key-password");
        // setActiveSession stored it in memory for next time.
        expect(await tabSessionCache.get(1)).toMatchObject({ localId: 1 });
    });

    it("throws SessionNotFound when there is no session anywhere", async () => {
        const { persistence } = setup();

        const error = await captureRejection(persistence.restoreSession(1));
        expect(error).toBeInstanceOf(SessionAuthError);
        expect((error as SessionError).code).toBe(
            SessionErrorCode.SessionNotFound,
        );
    });
});

describe("removeSession", () => {
    it("returns no user id when the session isn't saved", async () => {
        const { persistence, fetch } = setup();

        expect(await persistence.removeSession(99, "signOut")).toBe(undefined);
        expect(fetch).not.toHaveBeenCalled();
    });

    it("clears local state, revokes the session and returns its user id", async () => {
        const { persistence, sessionStore, tabSessionCache, fetch } = setup(
            () => jsonResponse(200),
        );
        await sessionStore.save(makeDbDto(1));
        await tabSessionCache.save({
            localId: 1,
            clientKey: "ck",
        });

        expect(await persistence.removeSession(1, "signOut")).toBe("user-1");
        expect(await sessionStore.get(1)).toBeUndefined();
        expect(await tabSessionCache.get(1)).toBeUndefined();
        const request = fetch.mock.calls[0]?.[0];
        expect(request?.method).toBe("DELETE");
        expect(request?.headers.get("x-pm-uid")).toBe("uid-1");
        expect(fetch.mock.calls[0]?.[1]).toEqual({
            policy: { retry: { maxRetries: 0 } },
        });
    });

    it("clears local state without a network call without revoking, and returns the user id", async () => {
        const { persistence, sessionStore, tabSessionCache, fetch } = setup();
        await sessionStore.save(makeDbDto(1));
        await tabSessionCache.save({
            localId: 1,
            clientKey: "ck",
        });

        expect(await persistence.removeSession(1, "unauthorized")).toBe(
            "user-1",
        );
        expect(await sessionStore.get(1)).toBeUndefined();
        expect(await tabSessionCache.get(1)).toBeUndefined();
        expect(fetch).not.toHaveBeenCalled();
    });

    it("returns the user id on a non-200 revoke response once local state is removed", async () => {
        const { persistence, sessionStore } = setup(() => jsonResponse(500));
        await sessionStore.save(makeDbDto(1));

        // The server revocation is best-effort; the session is already gone
        // locally, which is what consumers care about.
        expect(await persistence.removeSession(1, "signOut")).toBe("user-1");
        expect(await sessionStore.get(1)).toBeUndefined();
    });

    it("returns the user id even when the revoke request throws", async () => {
        const { persistence, sessionStore } = setup(() =>
            Promise.reject(new Error("offline")),
        );
        await sessionStore.save(makeDbDto(1));

        // A network failure on the best-effort revocation must not report the
        // sign-out as failed once local teardown has completed.
        expect(await persistence.removeSession(1, "signOut")).toBe("user-1");
        expect(await sessionStore.get(1)).toBeUndefined();
    });
});
