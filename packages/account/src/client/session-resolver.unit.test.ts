import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import {
    SessionResolver,
    GetSessionError,
    type GetSessionResult,
    type GetSessionOptions,
} from "./session-resolver.ts";
import {
    SessionError,
    SessionAuthError,
    SessionErrorCode,
    type SaveSessionParams,
    type Session,
    type SessionPersistence,
} from "../session/session-persistence.ts";
import {
    AuthorizeError,
    AuthorizeState,
    AuthorizeUnprocessableError,
    AuthorizeClient,
    type AuthorizeCallbackParameters,
    type PulledFork,
} from "../authorize/authorize-client.ts";
import { generateForkSecret } from "../authorize/fork-secret.ts";
import type { AccountSessionsCookie } from "../account-sessions/account-sessions-cookie.ts";
import { captureRejection, stubSessionStorage } from "../test-helpers.ts";

// The fork secret's crypto has its own tests, here only where it's kept matters
vi.mock("../authorize/fork-secret.ts", () => ({ generateForkSecret: vi.fn() }));

// AuthorizeState and the authorize paths stay real, on this sessionStorage
let storage: Map<string, string>;

beforeEach(() => {
    vi.mocked(generateForkSecret).mockReset().mockResolvedValue({
        forkSecret: "fork-secret",
        forkChallenge: "fork-challenge",
    });
    storage = stubSessionStorage();
});

afterEach(() => {
    vi.unstubAllGlobals();
});

function makeSessionDto(localId = 1): Session {
    return {
        localId,
        uid: `uid-${localId}`,
        userId: `user-${localId}`,
        persistent: true,
        trusted: true,
        accessTypeMask: 0,
        source: 0,
        keyPassword: "kp",
        clientKey: "ck",
        persistedAt: 1000,
    };
}

function makeSaveParams(localId = 1): SaveSessionParams {
    return {
        localId,
        uid: `uid-${localId}`,
        userId: `user-${localId}`,
        persistent: true,
        trusted: false,
        accessTypeMask: 0,
        source: 0,
        keyPassword: "kp",
    };
}

function makeFork(localId = 1): PulledFork {
    return {
        session: makeSaveParams(localId),
        accessToken: "access-token",
        refreshToken: "refresh-token",
    };
}

function makeCallbackParams(state = "state-key"): AuthorizeCallbackParameters {
    return { dto: { state } } as unknown as AuthorizeCallbackParameters;
}

function makeClient({
    fallback,
}: { fallback?: "saved-sessions" | "last-used" } = {}) {
    // Requests forks for real, pulling them is mocked. Off account's site,
    // so that forks are bound to a fork secret.
    const realAuthorizeClient = new AuthorizeClient({
        fetch: () => Promise.reject(new Error("no fetch")),
        app: "proton-calendar",
        accountUrl: new URL("https://account.proton.me"),
        redirectUrl: new URL("http://localhost:5173/"),
    });
    const authorizeClient = {
        parseCallbackUrl: vi.fn<AuthorizeClient["parseCallbackUrl"]>(
            () => null,
        ),
        pullFork: vi.fn<AuthorizeClient["pullFork"]>(),
        setForkCookies: vi.fn<AuthorizeClient["setForkCookies"]>(),
        revokeFork: vi.fn<AuthorizeClient["revokeFork"]>(),
        createAuthorizeUrl: vi.fn<AuthorizeClient["createAuthorizeUrl"]>(
            (intent, data) =>
                realAuthorizeClient.createAuthorizeUrl(intent, data),
        ),
    };
    const sessionPersistence = {
        restoreSession: vi.fn<SessionPersistence["restoreSession"]>(),
        listSavedLocalIds: vi.fn<SessionPersistence["listSavedLocalIds"]>(() =>
            Promise.resolve([]),
        ),
        getLastUsedLocalId: vi.fn<SessionPersistence["getLastUsedLocalId"]>(
            () => Promise.resolve(undefined),
        ),
        saveSession: vi.fn<SessionPersistence["saveSession"]>(),
        checkSession: vi.fn<SessionPersistence["checkSession"]>(),
        setActiveSession: vi.fn<SessionPersistence["setActiveSession"]>(),
        setOfflineKey: vi.fn<SessionPersistence["setOfflineKey"]>(),
        revokeSession: vi.fn<SessionPersistence["revokeSession"]>(),
    };
    // No `iaas` cookie unless a test sets one
    const accountSessionsCookie = {
        listLocalIds: vi.fn<AccountSessionsCookie["listLocalIds"]>(
            () => undefined,
        ),
        extendLifetime: vi.fn<AccountSessionsCookie["extendLifetime"]>(),
    };
    const resolver = new SessionResolver({
        authorizeClient: authorizeClient as unknown as AuthorizeClient,
        sessionPersistence: sessionPersistence as unknown as SessionPersistence,
        accountSessionsCookie:
            accountSessionsCookie as unknown as AccountSessionsCookie,
        fallback,
    });
    // resolve is the only way in: these take its two paths
    const client = {
        resolve: <T>(parameters: GetSessionOptions<T>) =>
            resolver.resolve(parameters),
        /** On account's callback, with a fork */
        handleCallback: ({
            authorizeCallbackParameters,
            localId,
        }: {
            authorizeCallbackParameters: AuthorizeCallbackParameters;
            localId?: number;
        }) => {
            authorizeClient.parseCallbackUrl.mockReturnValue(
                authorizeCallbackParameters,
            );
            return resolver.resolve({
                url: new URL("https://app.example/login"),
                localId,
            });
        },
        /** Anywhere else */
        restoreOrAuthorize: <T>(parameters: {
            localId?: number;
            email?: string;
            data?: T;
        }) =>
            resolver.resolve({
                url: new URL("https://app.example/"),
                ...parameters,
            }),
    };
    return {
        client,
        authorizeClient,
        sessionPersistence,
        accountSessionsCookie,
    };
}

/** The authorize state the redirect requests its fork under */
function getRedirectState(authorizeUrl: URL) {
    const state = authorizeUrl.searchParams.get("state");
    if (!state) {
        throw new Error("expected a state");
    }
    return { state, authorizeState: AuthorizeState.read(state) };
}

describe("handleCallback", () => {
    it("returns an authenticated result on success", async () => {
        const { client, authorizeClient, sessionPersistence } = makeClient();
        const fork = makeFork();
        const session = makeSessionDto();
        authorizeClient.pullFork.mockResolvedValue(fork);
        sessionPersistence.saveSession.mockResolvedValue(session);
        const state = new AuthorizeState({ returnTo: "/inbox" }).write();
        const authorizeCallbackParameters = makeCallbackParams(state);

        const result = await client.handleCallback({
            authorizeCallbackParameters,
        });

        if (result.type !== "authenticated") {
            throw new Error("expected authenticated result");
        }
        expect(result.session).toBe(session);
        expect(result.data).toEqual({ returnTo: "/inbox" });
        expect(authorizeClient.pullFork).toHaveBeenCalledWith(
            authorizeCallbackParameters,
            undefined,
        );
        expect(sessionPersistence.saveSession).toHaveBeenCalledWith(
            fork.session,
        );
    });

    it("proves the fork with the fork secret kept in its state", async () => {
        const { client, authorizeClient, sessionPersistence } = makeClient();
        authorizeClient.pullFork.mockResolvedValue(makeFork());
        sessionPersistence.saveSession.mockResolvedValue(makeSessionDto());
        const state = new AuthorizeState(null, "fork-secret").write();
        const authorizeCallbackParameters = makeCallbackParams(state);

        await client.handleCallback({
            authorizeCallbackParameters,
        });

        expect(authorizeClient.pullFork).toHaveBeenCalledWith(
            authorizeCallbackParameters,
            "fork-secret",
        );
    });

    it("forgets the authorize state once the session is saved", async () => {
        const { client, authorizeClient, sessionPersistence } = makeClient();
        const state = new AuthorizeState(null, "fork-secret").write();
        authorizeClient.pullFork.mockResolvedValue(makeFork());
        sessionPersistence.saveSession.mockImplementation(() => {
            // Still needed if saving the session fails
            expect(storage.size).toBe(1);
            return Promise.resolve(makeSessionDto());
        });

        await client.handleCallback({
            authorizeCallbackParameters: makeCallbackParams(state),
        });

        expect(storage.size).toBe(0);
    });

    it("keeps the authorize state when the fork can't be pulled for now", async () => {
        const { client, authorizeClient } = makeClient();
        const state = new AuthorizeState(null, "fork-secret").write();
        authorizeClient.pullFork.mockRejectedValue(new AuthorizeError(503, {}));

        await expect(
            client.handleCallback({
                authorizeCallbackParameters: makeCallbackParams(state),
            }),
        ).rejects.toBeInstanceOf(GetSessionError);

        // A reload pulls the same fork again, which needs the fork secret
        expect(AuthorizeState.read(state).forkSecret).toBe("fork-secret");
    });

    it.each([
        [
            "the fork can't be pulled",
            () => Promise.reject(new AuthorizeUnprocessableError(422, {})),
            () => Promise.resolve(makeSessionDto()),
        ],
        [
            "the session can't be saved",
            () => Promise.resolve(makeFork()),
            () =>
                Promise.reject(
                    new SessionAuthError({
                        code: SessionErrorCode.SessionExpired,
                        status: 401,
                    }),
                ),
        ],
    ])(
        "requests a new fork under a new authorize state when %s",
        async (_, pullFork, saveSession) => {
            const { client, authorizeClient, sessionPersistence } =
                makeClient();
            authorizeClient.pullFork.mockImplementation(pullFork);
            sessionPersistence.saveSession.mockImplementation(saveSession);
            const previousState = new AuthorizeState(
                { returnTo: "/inbox" },
                "previous-fork-secret",
            ).write();

            const result = await client.handleCallback({
                authorizeCallbackParameters: makeCallbackParams(previousState),
            });

            if (result.type !== "unauthorized") {
                throw new Error("expected unauthorized result");
            }
            expect(result.authorizeUrl.pathname).toBe("/authorize");
            const { state, authorizeState } = getRedirectState(
                result.authorizeUrl,
            );
            expect(state).not.toBe(previousState);
            expect(authorizeState).toEqual(
                new AuthorizeState({ returnTo: "/inbox" }, "fork-secret"),
            );
            expect(result.authorizeUrl.searchParams.get("forkChallenge")).toBe(
                "fork-challenge",
            );
            expect([...storage.keys()]).toEqual([`authorize-state-${state}`]);
        },
    );

    it("resumes the session it was given for the new fork", async () => {
        const { client, authorizeClient } = makeClient();
        authorizeClient.pullFork.mockRejectedValue(
            new AuthorizeUnprocessableError(422, {}),
        );

        const result = await client.handleCallback({
            authorizeCallbackParameters: makeCallbackParams(),
            localId: 4,
        });

        if (result.type !== "unauthorized") {
            throw new Error("expected unauthorized result");
        }
        expect(result.authorizeUrl.searchParams.get("u")).toBe("4");
        expect(result.authorizeUrl.searchParams.has("t")).toBe(false);
    });

    it("wraps a network AuthorizeError in a GetSessionError", async () => {
        const { client, authorizeClient } = makeClient();
        authorizeClient.pullFork.mockRejectedValue(
            new AuthorizeError(500, { Error: "boom", Code: 500 }),
        );

        const error = await captureRejection(
            client.handleCallback({
                authorizeCallbackParameters: makeCallbackParams(),
            }),
        );

        expect(error).toBeInstanceOf(GetSessionError);
        expect((error as Error).name).toBe("GetSessionError");
        expect((error as Error).message).toContain("Network error (500)");
        expect((error as Error).message).toContain("boom");
        expect((error as Error).cause).toBeInstanceOf(AuthorizeError);
    });

    it("wraps any other error in a GetSessionError, as its cause", async () => {
        const { client, authorizeClient } = makeClient();
        const original = new Error("unexpected");
        authorizeClient.pullFork.mockRejectedValue(original);

        const error = await captureRejection(
            client.handleCallback({
                authorizeCallbackParameters: makeCallbackParams(),
            }),
        );

        expect(error).toBeInstanceOf(GetSessionError);
        expect((error as Error).message).toBe("Couldn't get the session");
        expect((error as Error).cause).toBe(original);
    });

    it("says when the API didn't answer", async () => {
        const { client, authorizeClient } = makeClient();
        authorizeClient.pullFork.mockRejectedValue(
            new AuthorizeError(0, null, { cause: new TypeError("offline") }),
        );

        const error = await captureRejection(
            client.handleCallback({
                authorizeCallbackParameters: makeCallbackParams(),
            }),
        );

        expect(error).toBeInstanceOf(GetSessionError);
        expect((error as Error).message).toBe("Network error: no response");
    });

    describe("when the fork's local id already has a session", () => {
        const setup = (existing: Session | undefined) => {
            const { client, authorizeClient, sessionPersistence } =
                makeClient();
            const fork = makeFork();
            const saved = makeSessionDto();
            authorizeClient.pullFork.mockResolvedValue(fork);
            sessionPersistence.checkSession.mockResolvedValue(existing);
            sessionPersistence.saveSession.mockResolvedValue(saved);
            const getSession = async () => {
                const result = await client.handleCallback({
                    authorizeCallbackParameters: makeCallbackParams(),
                });
                if (result.type !== "authenticated") {
                    throw new Error("expected authenticated result");
                }
                return result.session;
            };
            return {
                authorizeClient,
                sessionPersistence,
                fork,
                saved,
                getSession,
            };
        };

        /** A stored session that gives what the fork would, under another UID */
        const makeExisting = (changes: Partial<Session> = {}): Session => ({
            ...makeSessionDto(),
            uid: "old-uid",
            trusted: false,
            ...changes,
        });

        it("keeps the user's session and revokes the fork", async () => {
            const existing = makeExisting();
            const { authorizeClient, sessionPersistence, fork, getSession } =
                setup(existing);

            expect(await getSession()).toBe(existing);

            expect(sessionPersistence.checkSession).toHaveBeenCalledWith(1);
            expect(authorizeClient.revokeFork).toHaveBeenCalledWith(fork);
            expect(sessionPersistence.setActiveSession).toHaveBeenCalledWith(
                existing,
            );
            expect(authorizeClient.setForkCookies).not.toHaveBeenCalled();
            expect(sessionPersistence.saveSession).not.toHaveBeenCalled();
            expect(storage.size).toBe(0);
        });

        it("adds the fork's offline key to the session it keeps", async () => {
            const existing = makeExisting();
            const { sessionPersistence, fork, getSession } = setup(existing);
            const offlineKey = { key: "offline-key", salt: "salt" };
            fork.session.offlineKey = offlineKey;
            const withOfflineKey = { ...existing, offlineKey };
            sessionPersistence.setOfflineKey.mockResolvedValue(withOfflineKey);

            expect(await getSession()).toBe(withOfflineKey);

            expect(sessionPersistence.setOfflineKey).toHaveBeenCalledWith(
                existing,
                offlineKey,
            );
            expect(sessionPersistence.setActiveSession).toHaveBeenCalledWith(
                withOfflineKey,
            );
        });

        it.each([
            ["another user's", { userId: "other-user" }],
            ["an admin access", { accessTypeMask: 1 }],
            // Saved before sources were, so read as Proton
            ["another source's", { source: 1 as const }],
            ["a non-persistent", { persistent: false }],
            ["a trusted", { trusted: true }],
            ["a pre-password-change", { keyPassword: "old-kp" }],
        ])(
            "replaces %s session with the fork, which saveSession revokes",
            async (_, changes) => {
                const {
                    authorizeClient,
                    sessionPersistence,
                    fork,
                    saved,
                    getSession,
                } = setup(makeExisting(changes));

                expect(await getSession()).toBe(saved);

                expect(authorizeClient.revokeFork).not.toHaveBeenCalled();
                expect(authorizeClient.setForkCookies).toHaveBeenCalledWith(
                    fork,
                );
                expect(sessionPersistence.saveSession).toHaveBeenCalledWith(
                    fork.session,
                );
            },
        );

        it.each([
            ["its cookies can't be set", "setForkCookies"],
            ["it can't be saved", "saveSession"],
        ] as const)(
            "keeps the existing session and revokes the fork when %s",
            async (_, failing) => {
                const {
                    authorizeClient,
                    sessionPersistence,
                    fork,
                    getSession,
                } = setup(makeExisting({ userId: "other-user" }));
                const failure = new AuthorizeUnprocessableError(422, {});
                if (failing === "setForkCookies") {
                    authorizeClient.setForkCookies.mockRejectedValue(failure);
                } else {
                    sessionPersistence.saveSession.mockRejectedValue(
                        new SessionAuthError({
                            code: SessionErrorCode.SessionExpired,
                            status: 401,
                        }),
                    );
                }

                await expect(getSession()).rejects.toThrow(
                    "expected authenticated result",
                );

                expect(authorizeClient.revokeFork).toHaveBeenCalledWith(fork);
                expect(sessionPersistence.revokeSession).not.toHaveBeenCalled();
            },
        );

        it("uses the fork when there's no working session", async () => {
            const {
                authorizeClient,
                sessionPersistence,
                fork,
                saved,
                getSession,
            } = setup(undefined);

            expect(await getSession()).toBe(saved);

            expect(sessionPersistence.revokeSession).not.toHaveBeenCalled();
            expect(authorizeClient.revokeFork).not.toHaveBeenCalled();
            expect(authorizeClient.setForkCookies).toHaveBeenCalledWith(fork);
        });
    });
});

describe("restoreOrAuthorize", () => {
    it("returns an authenticated result from the persisted session", async () => {
        const { client, sessionPersistence } = makeClient();
        const session = makeSessionDto(5);
        sessionPersistence.restoreSession.mockResolvedValue(session);

        const result = await client.restoreOrAuthorize({
            localId: 5,
            data: { foo: 1 },
        });

        if (result.type !== "authenticated") {
            throw new Error("expected authenticated result");
        }
        expect(result.session).toBe(session);
        expect(result.data).toBeNull();
        expect(sessionPersistence.restoreSession).toHaveBeenCalledWith(5);
    });

    it.each([
        [SessionErrorCode.SessionExpired, "expired"],
        [SessionErrorCode.SessionNotFound, "not-found"],
        [SessionErrorCode.Decryption, "corrupted"],
    ])("maps auth error code %i to reason '%s'", async (code, reason) => {
        const { client, sessionPersistence } = makeClient();
        sessionPersistence.restoreSession.mockRejectedValue(
            new SessionAuthError({ code }),
        );

        const result = await client.restoreOrAuthorize({
            localId: 5,
            data: { foo: 1 },
        });

        if (result.type !== "unauthorized") {
            throw new Error("expected unauthorized result");
        }
        expect(result.authorizeUrl.searchParams.get("reason")).toBe(reason);
    });

    it("binds the fork to a fork secret kept with the authorize state data", async () => {
        const { client, sessionPersistence } = makeClient();
        sessionPersistence.restoreSession.mockRejectedValue(
            new SessionAuthError({ code: SessionErrorCode.SessionExpired }),
        );

        const result = await client.restoreOrAuthorize({
            data: { returnTo: "/inbox" },
        });

        if (result.type !== "unauthorized") {
            throw new Error("expected unauthorized result");
        }
        expect(getRedirectState(result.authorizeUrl).authorizeState).toEqual(
            new AuthorizeState({ returnTo: "/inbox" }, "fork-secret"),
        );
        expect(result.authorizeUrl.searchParams.get("forkChallenge")).toBe(
            "fork-challenge",
        );
    });

    it("leaves the fork unbound when the fork secret can't be created", async () => {
        const { client, sessionPersistence } = makeClient();
        sessionPersistence.restoreSession.mockRejectedValue(
            new SessionAuthError({ code: SessionErrorCode.SessionExpired }),
        );
        vi.mocked(generateForkSecret).mockRejectedValue(
            new Error("NotSupportedError"),
        );

        const result = await client.restoreOrAuthorize({
            data: { returnTo: "/inbox" },
        });

        if (result.type !== "unauthorized") {
            throw new Error("expected unauthorized result");
        }
        expect(getRedirectState(result.authorizeUrl).authorizeState).toEqual(
            new AuthorizeState({ returnTo: "/inbox" }, undefined),
        );
        expect(result.authorizeUrl.searchParams.has("forkChallenge")).toBe(
            false,
        );
    });

    it("uses localId for the redirect when given", async () => {
        const { client, sessionPersistence } = makeClient();
        sessionPersistence.restoreSession.mockRejectedValue(
            new SessionAuthError({
                code: SessionErrorCode.SessionExpired,
                localId: 9,
            }),
        );

        const result = await client.restoreOrAuthorize({
            localId: 5,
            data: null,
        });

        if (result.type !== "unauthorized") {
            throw new Error("expected unauthorized result");
        }
        expect(result.authorizeUrl.searchParams.get("u")).toBe("5");
    });

    it("uses the last used session's localId for the redirect without a localId", async () => {
        const { client, sessionPersistence } = makeClient();
        sessionPersistence.listSavedLocalIds.mockResolvedValue([9]);
        sessionPersistence.restoreSession.mockRejectedValue(
            new SessionAuthError({
                code: SessionErrorCode.SessionExpired,
                localId: 9,
            }),
        );

        const result = await client.restoreOrAuthorize({
            data: null,
        });

        if (result.type !== "unauthorized") {
            throw new Error("expected unauthorized result");
        }
        expect(result.authorizeUrl.searchParams.get("u")).toBe("9");
    });

    it("wraps a network SessionError in a GetSessionError", async () => {
        const { client, sessionPersistence } = makeClient();
        sessionPersistence.restoreSession.mockRejectedValue(
            new SessionError({
                code: SessionErrorCode.Network,
                status: 503,
                json: { Error: "down" },
            }),
        );

        const error = await captureRejection(
            client.restoreOrAuthorize({
                localId: 5,
                data: null,
            }),
        );

        expect(error).toBeInstanceOf(GetSessionError);
        expect((error as Error).message).toContain("Network error (503)");
    });

    it("wraps any other error in a GetSessionError, as its cause", async () => {
        const { client, sessionPersistence } = makeClient();
        const original = new Error("unexpected");
        sessionPersistence.restoreSession.mockRejectedValue(original);

        const error = await captureRejection(
            client.restoreOrAuthorize({
                localId: 5,
                data: null,
            }),
        );

        expect(error).toBeInstanceOf(GetSessionError);
        expect((error as Error).cause).toBe(original);
    });

    describe("instead of a session that can't be resumed", () => {
        const authError = (code: SessionErrorCode) =>
            new SessionAuthError({ code });

        const getAuthorizeUrl = (result: GetSessionResult<null>) => {
            if (result.type !== "unauthorized") {
                throw new Error("expected unauthorized result");
            }
            return result.authorizeUrl;
        };

        /** Session 2 is requested and gone. Session 0 can be resumed. */
        const setup = (
            accountLocalIds: number[] | undefined,
            storedLocalIds: number[],
        ) => {
            const { client, sessionPersistence, accountSessionsCookie } =
                makeClient();
            const resumable = makeSessionDto(0);
            accountSessionsCookie.listLocalIds.mockReturnValue(accountLocalIds);
            sessionPersistence.listSavedLocalIds.mockResolvedValue(
                storedLocalIds,
            );
            sessionPersistence.restoreSession.mockImplementation((localId) =>
                localId === 0
                    ? Promise.resolve(resumable)
                    : Promise.reject(
                          authError(SessionErrorCode.SessionNotFound),
                      ),
            );
            const getRequestedLocalIds = () =>
                sessionPersistence.restoreSession.mock.calls.map(
                    ([localId]) => localId,
                );
            return {
                client,
                sessionPersistence,
                resumable,
                getRequestedLocalIds,
            };
        };

        it.each([
            SessionErrorCode.SessionNotFound,
            SessionErrorCode.SessionExpired,
            SessionErrorCode.Decryption,
        ])(
            "resumes the last used session when account doesn't list the requested one (code %i)",
            async (code) => {
                const {
                    client,
                    sessionPersistence,
                    resumable,
                    getRequestedLocalIds,
                } = setup([0], [0]);
                sessionPersistence.restoreSession.mockImplementation(
                    (localId) =>
                        localId === 0
                            ? Promise.resolve(resumable)
                            : Promise.reject(authError(code)),
                );

                const result = await client.restoreOrAuthorize({
                    localId: 2,
                    data: null,
                });

                expect(result).toEqual({
                    type: "authenticated",
                    session: resumable,
                    data: null,
                });
                expect(getRequestedLocalIds()).toEqual([2, 0]);
            },
        );

        it("tries the stored sessions account lists, the last used first, until one can be resumed", async () => {
            // Session 1 is gone too, and account doesn't list session 4
            const { client, resumable, getRequestedLocalIds } = setup(
                [0, 1],
                [1, 4, 0],
            );

            const result = await client.restoreOrAuthorize({
                localId: 2,
                data: null,
            });

            expect(result).toEqual({
                type: "authenticated",
                session: resumable,
                data: null,
            });
            expect(getRequestedLocalIds()).toEqual([2, 1, 0]);
        });

        it.each([
            ["when account lists it, to fork it", [0, 2], [0]],
            ["without the iaas cookie", undefined, [0]],
            ["when account lists none of the stored sessions", [0], [1]],
            ["without stored sessions", [0], []],
        ])(
            "sends the user to account for the requested session %s",
            async (_, accountLocalIds, storedLocalIds) => {
                const { client, getRequestedLocalIds } = setup(
                    accountLocalIds,
                    storedLocalIds,
                );

                const url = getAuthorizeUrl(
                    await client.restoreOrAuthorize({
                        localId: 2,
                        data: null,
                    }),
                );

                expect(url.searchParams.get("u")).toBe("2");
                expect(getRequestedLocalIds()).toEqual([2]);
            },
        );

        it("sends the user to account for the requested session when none of the others can be resumed either", async () => {
            const { client, sessionPersistence, getRequestedLocalIds } = setup(
                [0, 1],
                [0, 1],
            );
            sessionPersistence.restoreSession.mockImplementation((localId) =>
                Promise.reject(
                    authError(
                        localId === 2
                            ? SessionErrorCode.SessionNotFound
                            : SessionErrorCode.SessionExpired,
                    ),
                ),
            );

            const url = getAuthorizeUrl(
                await client.restoreOrAuthorize({ localId: 2, data: null }),
            );

            expect(url.searchParams.get("u")).toBe("2");
            expect(url.searchParams.get("reason")).toBe("not-found");
            expect(getRequestedLocalIds()).toEqual([2, 0, 1]);
        });

        it("tries the others with an email too, and passes it to account when none can be resumed", async () => {
            const { client, sessionPersistence, getRequestedLocalIds } = setup(
                [0],
                [0],
            );
            sessionPersistence.restoreSession.mockRejectedValue(
                authError(SessionErrorCode.SessionNotFound),
            );

            const url = getAuthorizeUrl(
                await client.restoreOrAuthorize({
                    localId: 2,
                    email: "user@proton.me",
                    data: null,
                }),
            );

            expect(url.searchParams.get("u")).toBe("2");
            expect(url.searchParams.get("email")).toBe("user@proton.me");
            expect(getRequestedLocalIds()).toEqual([2, 0]);
        });

        describe("without a local id", () => {
            const expired = (localId: number) =>
                new SessionAuthError({
                    code: SessionErrorCode.SessionExpired,
                    localId: localId,
                    status: 401,
                });

            /** The last used session, 5, is gone. Session 0 can be resumed. */
            const setupLastUsedGone = (
                accountLocalIds: number[] | undefined,
            ) => {
                const setupResult = setup(accountLocalIds, [5, 0]);
                setupResult.sessionPersistence.restoreSession.mockImplementation(
                    (localId) =>
                        localId === 0
                            ? Promise.resolve(setupResult.resumable)
                            : Promise.reject(expired(localId)),
                );
                return setupResult;
            };

            it.each([
                ["account lists them", [0, 5]],
                ["there's no iaas cookie", undefined],
            ])(
                "tries the stored sessions, the last used first, when %s",
                async (_, accountLocalIds) => {
                    const { client, resumable, getRequestedLocalIds } =
                        setupLastUsedGone(accountLocalIds);

                    const result = await client.restoreOrAuthorize({
                        data: null,
                    });

                    expect(result).toEqual({
                        type: "authenticated",
                        session: resumable,
                        data: null,
                    });
                    expect(getRequestedLocalIds()).toEqual([5, 0]);
                },
            );

            it("skips the stored sessions account doesn't list", async () => {
                const { client, getRequestedLocalIds } = setupLastUsedGone([0]);

                const result = await client.restoreOrAuthorize({ data: null });

                expect(result.type).toBe("authenticated");
                expect(getRequestedLocalIds()).toEqual([0]);
            });

            it("sends the user to account for the last used session when none can be resumed", async () => {
                const { client, sessionPersistence, getRequestedLocalIds } =
                    setupLastUsedGone([0, 5]);
                sessionPersistence.restoreSession.mockImplementation(
                    (localId) => Promise.reject(expired(localId)),
                );

                const url = getAuthorizeUrl(
                    await client.restoreOrAuthorize({ data: null }),
                );

                expect(url.searchParams.get("u")).toBe("5");
                expect(url.searchParams.get("reason")).toBe("expired");
                expect(getRequestedLocalIds()).toEqual([5, 0]);
            });

            it("sends the user to account without stored sessions", async () => {
                const { client, getRequestedLocalIds } = setup([0], []);

                const url = getAuthorizeUrl(
                    await client.restoreOrAuthorize({ data: null }),
                );

                expect(url.searchParams.has("u")).toBe(false);
                expect(url.searchParams.get("reason")).toBe("not-found");
                expect(getRequestedLocalIds()).toEqual([]);
            });
        });

        it.each([
            ["the requested session", 2, [2]],
            ["another session, without trying the next one", 1, [2, 1]],
        ])(
            "throws a network error resuming %s",
            async (_, failingLocalId, requestedLocalIds) => {
                const { client, sessionPersistence, getRequestedLocalIds } =
                    setup([0, 1], [1, 0]);
                sessionPersistence.restoreSession.mockImplementation(
                    (localId) =>
                        Promise.reject(
                            localId === failingLocalId
                                ? new SessionError({
                                      code: SessionErrorCode.Network,
                                      status: 503,
                                  })
                                : authError(SessionErrorCode.SessionNotFound),
                        ),
                );

                await expect(
                    client.restoreOrAuthorize({ localId: 2, data: null }),
                ).rejects.toBeInstanceOf(GetSessionError);
                expect(getRequestedLocalIds()).toEqual(requestedLocalIds);
            },
        );
    });
});

describe("restoreOrAuthorize with the last-used fallback, as the clients repo", () => {
    /** Sessions 0 and 1 are saved, 1 is the last used */
    const setup = (options: {
        accountLocalIds: number[];
        lastUsed?: number;
        working?: number[];
    }) => {
        const { accountLocalIds, working = [0, 1] } = options;
        const lastUsed = "lastUsed" in options ? options.lastUsed : 1;
        const { client, sessionPersistence, accountSessionsCookie } =
            makeClient({ fallback: "last-used" });
        accountSessionsCookie.listLocalIds.mockReturnValue(accountLocalIds);
        sessionPersistence.listSavedLocalIds.mockResolvedValue([1, 0]);
        sessionPersistence.getLastUsedLocalId.mockResolvedValue(lastUsed);
        sessionPersistence.restoreSession.mockImplementation((localId) =>
            working.includes(localId)
                ? Promise.resolve(makeSessionDto(localId))
                : Promise.reject(
                      new SessionAuthError({
                          code: SessionErrorCode.SessionNotFound,
                      }),
                  ),
        );
        const getRequestedLocalIds = () =>
            sessionPersistence.restoreSession.mock.calls.map(
                ([localId]) => localId,
            );
        return { client, getRequestedLocalIds };
    };
    const getAuthorizeUrl = (result: GetSessionResult<null>) => {
        if (result.type !== "unauthorized") {
            throw new Error("expected unauthorized result");
        }
        return result.authorizeUrl;
    };

    it("restores the last used session without a local id", async () => {
        const { client, getRequestedLocalIds } = setup({
            accountLocalIds: [0, 1],
        });

        const result = await client.restoreOrAuthorize({ data: null });

        expect(result.type === "authenticated" && result.session.localId).toBe(
            1,
        );
        expect(getRequestedLocalIds()).toEqual([1]);
    });

    it("restores the last used session without a local id even when account doesn't list it, as if requested", async () => {
        const { client, getRequestedLocalIds } = setup({
            accountLocalIds: [0],
        });

        const result = await client.restoreOrAuthorize({ data: null });

        expect(result.type === "authenticated" && result.session.localId).toBe(
            1,
        );
        expect(getRequestedLocalIds()).toEqual([1]);
    });

    it("sends the user to account without a local id when nothing was used last", async () => {
        const { client, getRequestedLocalIds } = setup({
            accountLocalIds: [0, 1],
            lastUsed: undefined,
        });

        const url = getAuthorizeUrl(
            await client.restoreOrAuthorize({ data: null }),
        );

        expect(url.searchParams.has("u")).toBe(false);
        expect(getRequestedLocalIds()).toEqual([]);
    });

    it("sends the user to account when the last used session can't be resumed without a local id, without trying the others", async () => {
        const { client, getRequestedLocalIds } = setup({
            accountLocalIds: [0, 1],
            working: [0],
        });

        getAuthorizeUrl(await client.restoreOrAuthorize({ data: null }));

        expect(getRequestedLocalIds()).toEqual([1]);
    });

    it("resumes the last used session when account doesn't list the requested one", async () => {
        const { client, getRequestedLocalIds } = setup({
            accountLocalIds: [0, 1],
        });

        const result = await client.restoreOrAuthorize({
            localId: 2,
            data: null,
        });

        expect(result.type === "authenticated" && result.session.localId).toBe(
            1,
        );
        expect(getRequestedLocalIds()).toEqual([2, 1]);
    });

    it.each([
        ["when the last used one can't be resumed either", [0, 1], [0]],
        ["when account doesn't list the last used one", [0], [0, 1]],
    ])(
        "doesn't try another saved session instead of the requested one %s",
        async (_, accountLocalIds, working) => {
            const { client } = setup({ accountLocalIds, working });

            const url = getAuthorizeUrl(
                await client.restoreOrAuthorize({ localId: 2, data: null }),
            );

            expect(url.searchParams.get("u")).toBe("2");
        },
    );
});

describe("resolve", () => {
    it.each<
        [
            string,
            (
                setup: ReturnType<typeof makeClient>,
            ) => Omit<GetSessionOptions<null>, "signedOutPath">,
        ]
    >([
        [
            "the session can't be restored",
            ({ sessionPersistence }) => {
                sessionPersistence.restoreSession.mockRejectedValue(
                    new SessionAuthError({
                        code: SessionErrorCode.SessionExpired,
                    }),
                );
                return { url: new URL("https://app.example/"), localId: 5 };
            },
        ],
        [
            "only an email is given",
            () => ({
                url: new URL("https://app.example/"),
                email: "user@proton.me",
            }),
        ],
        [
            "the fork can't be pulled",
            ({ authorizeClient }) => {
                authorizeClient.parseCallbackUrl.mockReturnValue(
                    makeCallbackParams(),
                );
                authorizeClient.pullFork.mockRejectedValue(
                    new AuthorizeUnprocessableError(422, {}),
                );
                return { url: new URL("https://app.example/login") };
            },
        ],
    ])(
        "has account send users with no account signed in to signedOutPath when %s",
        async (_, arrange) => {
            const setup = makeClient();

            const result = await setup.client.resolve({
                ...arrange(setup),
                signedOutPath: "/guest",
            });

            if (result.type !== "unauthorized") {
                throw new Error("expected unauthorized result");
            }
            expect(result.authorizeUrl.searchParams.get("uru")).toBe("/guest");
        },
    );

    it("routes to the callback flow when the URL has callback params", async () => {
        const {
            client,
            authorizeClient,
            sessionPersistence,
            accountSessionsCookie,
        } = makeClient();
        authorizeClient.parseCallbackUrl.mockReturnValue(
            makeCallbackParams("state-key"),
        );
        authorizeClient.pullFork.mockResolvedValue(makeFork());
        sessionPersistence.saveSession.mockResolvedValue(makeSessionDto());

        const result = await client.resolve({
            url: new URL("https://app.example/login"),
            data: null,
        });

        expect(result.type).toBe("authenticated");
        expect(authorizeClient.pullFork).toHaveBeenCalled();
        expect(sessionPersistence.restoreSession).not.toHaveBeenCalled();
        // Extends the iaas cookie's lifetime
        expect(accountSessionsCookie.extendLifetime).toHaveBeenCalledTimes(1);
    });

    describe("called again while running", () => {
        const callbackUrl = new URL("https://app.example/login#selector=x");

        /** The fork is pulled once `pull` is called */
        const setupPendingPull = () => {
            const { client, authorizeClient, sessionPersistence } =
                makeClient();
            authorizeClient.parseCallbackUrl.mockReturnValue(
                makeCallbackParams(),
            );
            let pull = () => {};
            authorizeClient.pullFork.mockImplementation(
                () =>
                    new Promise((resolve) => {
                        pull = () => resolve(makeFork());
                    }),
            );
            sessionPersistence.saveSession.mockResolvedValue(makeSessionDto());
            return { client, authorizeClient, pull: () => pull() };
        };

        it("shares the call for the same URL, which pulls the fork once", async () => {
            const { client, authorizeClient, pull } = setupPendingPull();

            // E.g. a React effect, run twice under StrictMode
            const first = client.resolve({ url: callbackUrl, data: null });
            const second = client.resolve({ url: callbackUrl, data: null });
            pull();
            const results = await Promise.all([first, second]);

            expect(authorizeClient.pullFork).toHaveBeenCalledTimes(1);
            expect(results[0].type).toBe("authenticated");
            expect(results[1]).toBe(results[0]);
        });

        it("makes a new call once the first is done", async () => {
            const { client, authorizeClient, pull } = setupPendingPull();

            const first = client.resolve({ url: callbackUrl, data: null });
            pull();
            await first;
            const second = client.resolve({ url: callbackUrl, data: null });
            pull();
            await second;

            expect(authorizeClient.pullFork).toHaveBeenCalledTimes(2);
        });

        it("shares a failure too, then makes a new call", async () => {
            const { client, authorizeClient } = makeClient();
            authorizeClient.parseCallbackUrl.mockReturnValue(
                makeCallbackParams(),
            );
            authorizeClient.pullFork.mockRejectedValue(new Error("unexpected"));

            const results = await Promise.allSettled([
                client.resolve({ url: callbackUrl, data: null }),
                client.resolve({ url: callbackUrl, data: null }),
            ]);
            await client
                .resolve({ url: callbackUrl, data: null })
                .catch(() => {});

            expect(results.map(({ status }) => status)).toEqual([
                "rejected",
                "rejected",
            ]);
            expect(authorizeClient.pullFork).toHaveBeenCalledTimes(2);
        });

        it("doesn't share calls for other sessions", async () => {
            const { client, sessionPersistence } = makeClient();
            sessionPersistence.restoreSession.mockImplementation((localId) =>
                Promise.resolve(makeSessionDto(localId)),
            );
            const url = new URL("https://app.example/");

            const results = await Promise.all([
                client.resolve({ url, localId: 1, data: null }),
                client.resolve({ url, localId: 2, data: null }),
            ]);

            expect(
                results.map(
                    (result) =>
                        result.type === "authenticated" &&
                        result.session.localId,
                ),
            ).toEqual([1, 2]);
        });
    });

    it("sends the user to account for an email without a local id, not to the last used session", async () => {
        const { client, sessionPersistence, accountSessionsCookie } =
            makeClient();
        sessionPersistence.restoreSession.mockResolvedValue(makeSessionDto(7));

        const result = await client.resolve({
            url: new URL("https://app.example/?email=user%40proton.me"),
            email: "user@proton.me",
            data: null,
        });

        if (result.type !== "unauthorized") {
            throw new Error("expected unauthorized result");
        }
        expect(result.authorizeUrl.searchParams.get("email")).toBe(
            "user@proton.me",
        );
        expect(result.authorizeUrl.searchParams.has("u")).toBe(false);
        expect(sessionPersistence.restoreSession).not.toHaveBeenCalled();
        expect(accountSessionsCookie.extendLifetime).not.toHaveBeenCalled();
    });

    it("routes to the storage flow when there are no callback params", async () => {
        const {
            client,
            authorizeClient,
            sessionPersistence,
            accountSessionsCookie,
        } = makeClient();
        authorizeClient.parseCallbackUrl.mockReturnValue(null);
        sessionPersistence.restoreSession.mockResolvedValue(makeSessionDto(7));

        const result = await client.resolve({
            url: new URL("https://app.example/"),
            localId: 7,
            data: null,
        });

        expect(result.type).toBe("authenticated");
        expect(authorizeClient.pullFork).not.toHaveBeenCalled();
        expect(sessionPersistence.restoreSession).toHaveBeenCalledWith(7);
        expect(accountSessionsCookie.extendLifetime).toHaveBeenCalledTimes(1);
    });
});
