import {
    describe,
    it,
    expect,
    expectTypeOf,
    beforeEach,
    afterEach,
    vi,
} from "vitest";
import { ServiceType } from "@protontech/fetch/policy.ts";
import { SessionSource } from "../session/session-source.ts";
import {
    AuthorizeCallbackParameters,
    AuthorizeClient,
    AuthorizeError,
    AuthorizeParameters,
    type AuthorizeParametersOptions,
    AuthorizeState,
    AuthorizeUnprocessableError,
    type AuthorizeIntent,
    type PulledFork,
} from "./authorize-client.ts";
import { generateForkSecret } from "./fork-secret.ts";
import { decryptForkPayload } from "./fork-payload-crypto.ts";
import {
    captureRejection,
    FakeRequest,
    stubSessionStorage,
} from "../test-helpers.ts";

// The fork secret's crypto has its own tests, here only where it's kept matters
vi.mock("./fork-secret.ts", () => ({ generateForkSecret: vi.fn() }));
// The payload's crypto has its own tests, here only what the pull returns matters
vi.mock("@protontech/crypto/subtle/aesGcm.ts", () => ({ importKey: vi.fn() }));
vi.mock("./fork-payload-crypto.ts", () => ({
    decryptForkPayload: vi.fn(() =>
        Promise.resolve({ keyPassword: "key-password" }),
    ),
}));

let storage: Map<string, string>;

beforeEach(() => {
    vi.mocked(generateForkSecret).mockReset().mockResolvedValue({
        forkSecret: "fork-secret",
        forkChallenge: "fork-challenge",
    });
    storage = stubSessionStorage();
    vi.stubGlobal("Request", FakeRequest);
});

afterEach(() => {
    vi.unstubAllGlobals();
});

describe("AuthorizeState", () => {
    it("keeps the data and fork secret under a new key", () => {
        const key = new AuthorizeState(
            { returnTo: "/inbox" },
            "fork-secret",
        ).write();

        // 32 random bytes, base64url encoded
        expect(key).toMatch(/^[\w-]{43}$/);
        expect([...storage.keys()]).toEqual([`authorize-state-${key}`]);
        expect(AuthorizeState.read(key)).toEqual(
            new AuthorizeState({ returnTo: "/inbox" }, "fork-secret"),
        );
    });

    it("keeps the data of an unbound fork", () => {
        const key = new AuthorizeState({ returnTo: "/inbox" }).write();

        expect(AuthorizeState.read(key)).toEqual(
            new AuthorizeState({ returnTo: "/inbox" }, undefined),
        );
    });

    it("uses a new key for every state", () => {
        const keys = [
            new AuthorizeState(null).write(),
            new AuthorizeState(null).write(),
        ];

        expect(keys[0]).not.toBe(keys[1]);
        expect(storage.size).toBe(2);
    });

    it("keeps the state until it's removed", () => {
        const key = new AuthorizeState(null, "fork-secret").write();
        const otherKey = new AuthorizeState(null, "other-fork-secret").write();

        AuthorizeState.read(key);
        expect(storage.size).toBe(2);

        AuthorizeState.remove(key);
        expect([...storage.keys()]).toEqual([`authorize-state-${otherKey}`]);
        expect(AuthorizeState.read(key)).toEqual(new AuthorizeState(null));
    });

    it("ignores states kept before fork secrets", () => {
        // The bare data, from a sign-in in progress when the app was updated
        storage.set("authorize-old-key", JSON.stringify({ data: "/inbox" }));

        expect(AuthorizeState.read("old-key")).toEqual(
            new AuthorizeState(null),
        );
    });

    it("restores nothing from a corrupted state", () => {
        storage.set("authorize-state-state-key", "{");

        expect(AuthorizeState.read("state-key")).toEqual(
            new AuthorizeState(null),
        );
    });

    it("restores nothing without sessionStorage", () => {
        vi.stubGlobal("sessionStorage", undefined);

        expect(AuthorizeState.read("state-key")).toEqual(
            new AuthorizeState(null),
        );
        expect(() => AuthorizeState.remove("state-key")).not.toThrow();
    });
});

describe("AuthorizeParameters", () => {
    it("takes the reasons account knows", () => {
        expectTypeOf<AuthorizeParametersOptions["reason"]>().toEqualTypeOf<
            "signout" | "expired" | "not-found" | "corrupted" | undefined
        >();
    });

    it("sends the fork challenge to account", () => {
        const searchParams = new URLSearchParams(
            new AuthorizeParameters({
                app: "proton-calendar",
                forkChallenge: "fork-challenge",
            }).serialize(),
        );

        expect(searchParams.get("forkChallenge")).toBe("fork-challenge");
    });

    it("leaves the fork challenge out by default", () => {
        const searchParams = new URLSearchParams(
            new AuthorizeParameters({ app: "proton-calendar" }).serialize(),
        );

        expect(searchParams.has("forkChallenge")).toBe(false);
    });
});

const makeAuthorizeClient = (
    fetch: typeof window.fetch = () => Promise.reject(new Error("no fetch")),
    redirectUrl = new URL("https://calendar.proton.me/"),
) =>
    new AuthorizeClient({
        fetch,
        app: "proton-calendar",
        accountUrl: new URL("https://account.proton.me"),
        redirectUrl,
    });

describe("AuthorizeClient.createAuthorizeUrl", () => {
    it("requests the fork at account, keeping the data", async () => {
        const url = await makeAuthorizeClient().createAuthorizeUrl(
            { type: "switch" },
            { returnTo: "/inbox" },
        );

        expect(url.origin).toBe("https://account.proton.me");
        expect(url.pathname).toBe("/authorize");
        expect(url.searchParams.get("app")).toBe("proton-calendar");
        expect(url.searchParams.get("redirectUrl")).toBe(
            "https://calendar.proton.me/",
        );
        const state = url.searchParams.get("state");
        expect(state).toMatch(/^[\w-]{43}$/);
        expect(AuthorizeState.read(state ?? "")).toEqual(
            new AuthorizeState({ returnTo: "/inbox" }),
        );
    });

    it.each([
        ["localhost", "http://localhost:5173/", true],
        ["a Tauri app", "tauri://localhost/", true],
        ["a Tauri app on Windows", "https://tauri.localhost/", true],
        ["another site", "https://calendar.example.com/", true],
        ["account's site without https", "http://calendar.proton.me/", true],
        ["account's site", "https://calendar.proton.me/", false],
    ])(
        "binds the fork to a fork secret kept with the data when account sends it to %s: %s",
        async (_, redirectUrl, bound) => {
            const url = await makeAuthorizeClient(
                undefined,
                new URL(redirectUrl),
            ).createAuthorizeUrl({ type: "switch" }, { returnTo: "/inbox" });

            expect(url.searchParams.get("forkChallenge")).toBe(
                bound ? "fork-challenge" : null,
            );
            expect(
                AuthorizeState.read(url.searchParams.get("state") ?? ""),
            ).toEqual(
                new AuthorizeState(
                    { returnTo: "/inbox" },
                    bound ? "fork-secret" : undefined,
                ),
            );
        },
    );

    it("doesn't bind the fork when account sends it to its default, the app on account's site", async () => {
        const url = await new AuthorizeClient({
            fetch: () => Promise.reject(new Error("no fetch")),
            app: "proton-calendar",
            accountUrl: new URL("https://account.proton.me"),
        }).createAuthorizeUrl({ type: "switch" });

        expect(url.searchParams.has("forkChallenge")).toBe(false);
        expect(generateForkSecret).not.toHaveBeenCalled();
    });

    it("uses a new state for every fork", async () => {
        const authorizeClient = makeAuthorizeClient();
        const states = [
            (
                await authorizeClient.createAuthorizeUrl({ type: "switch" })
            ).searchParams.get("state"),
            (
                await authorizeClient.createAuthorizeUrl({ type: "switch" })
            ).searchParams.get("state"),
        ];

        expect(states[1]).not.toBe(states[0]);
        expect([...storage.keys()]).toEqual([
            `authorize-state-${states[0]}`,
            `authorize-state-${states[1]}`,
        ]);
        expect(AuthorizeState.read(states[0] ?? "")).toEqual(
            new AuthorizeState(null),
        );
    });

    it("leaves the fork unbound when the fork secret can't be created", async () => {
        vi.mocked(generateForkSecret).mockRejectedValue(
            new Error("NotSupportedError"),
        );

        const url = await makeAuthorizeClient(
            undefined,
            new URL("http://localhost:5173/"),
        ).createAuthorizeUrl({ type: "switch" }, { returnTo: "/inbox" });

        expect(url.searchParams.has("forkChallenge")).toBe(false);
        expect(
            AuthorizeState.read(url.searchParams.get("state") ?? ""),
        ).toEqual(new AuthorizeState({ returnTo: "/inbox" }, undefined));
    });

    it("leaves the fork unbound when nothing can be kept in this tab", async () => {
        vi.stubGlobal("sessionStorage", {
            setItem: () => {
                throw new Error("QuotaExceededError");
            },
        });

        const url = await makeAuthorizeClient().createAuthorizeUrl(
            { type: "sign-out", sessions: [{ localId: 1, userId: "user-id" }] },
            { returnTo: "/inbox" },
        );

        expect(url.searchParams.get("reason")).toBe("signout");
        expect(url.searchParams.has("state")).toBe(false);
        expect(url.searchParams.has("forkChallenge")).toBe(false);
    });

    it("resumes the session at account", async () => {
        const url = await makeAuthorizeClient().createAuthorizeUrl({
            type: "resume",
            localId: 3,
            reason: "not-found",
            email: "user@proton.me",
        });

        expect(url.searchParams.get("u")).toBe("3");
        expect(url.searchParams.get("reason")).toBe("not-found");
        expect(url.searchParams.get("email")).toBe("user@proton.me");
        expect(url.searchParams.has("t")).toBe(false);
        // Account then shows its sign-in page when no account is signed in
        expect(url.searchParams.has("uru")).toBe(false);
    });
});

describe("AuthorizeClient.getAuthorizeLink", () => {
    it("links to account without binding the fork nor keeping anything", () => {
        const url = makeAuthorizeClient().getAuthorizeLink({ type: "switch" });

        expect(url.origin).toBe("https://account.proton.me");
        expect(url.pathname).toBe("/authorize");
        expect(url.searchParams.get("app")).toBe("proton-calendar");
        expect(url.searchParams.has("state")).toBe(false);
        expect(url.searchParams.has("forkChallenge")).toBe(false);
        expect(generateForkSecret).not.toHaveBeenCalled();
        expect(storage.size).toBe(0);
    });

    it.each<[AuthorizeIntent, Record<string, string>]>([
        // Account signs in with its only account, or asks
        [{ type: "sign-in" }, {}],
        [{ type: "switch" }, { t: "1" }],
        [{ type: "add-account" }, { t: "3" }],
        [{ type: "sign-up" }, { t: "2" }],
        [
            { type: "sign-out", sessions: [{ localId: 1, userId: "user-id" }] },
            { t: "1", reason: "signout" },
        ],
        // Account forks the session again if it still has it
        [
            { type: "reauthorize", localId: 2, email: "user@proton.me" },
            { u: "2", reason: "expired", email: "user@proton.me" },
        ],
        [
            { type: "reauthorize", localId: 2 },
            { u: "2", reason: "expired" },
        ],
    ])("requests %o from account as %o", (intent, parameters) => {
        const { searchParams } = makeAuthorizeClient().getAuthorizeLink(intent);

        for (const name of ["t", "reason", "email", "u"]) {
            expect(searchParams.get(name)).toBe(parameters[name] ?? null);
        }
    });

    it.each([
        [{}, null, null],
        [{ all: true, clearDeviceRecovery: true }, "all", "true"],
    ])(
        "signs out at account with %o as type %o and clear-recovery %o",
        (options, type, clearRecovery) => {
            const { searchParams } = makeAuthorizeClient().getAuthorizeLink({
                type: "sign-out",
                sessions: [{ localId: 1, userId: "user-id" }],
                ...options,
            });

            expect(searchParams.get("type")).toBe(type);
            expect(searchParams.get("clear-recovery")).toBe(clearRecovery);
        },
    );

    it("signs the sessions out at account, by local id and user id as account reads them", () => {
        const url = makeAuthorizeClient().getAuthorizeLink({
            type: "sign-out",
            sessions: [{ localId: 1, userId: "user-id" }],
        });
        const sessions = new URLSearchParams(url.hash.slice(1)).get("sessions");

        expect(
            JSON.parse(
                new TextDecoder().decode(
                    Uint8Array.fromBase64(sessions ?? "", {
                        alphabet: "base64url",
                    }),
                ),
            ),
        ).toEqual([{ l: 1, id: "user-id" }]);
    });

    it("keeps the sign-out hash where URLSearchParams has no size, e.g. Safari 14", () => {
        const size = Object.getOwnPropertyDescriptor(
            URLSearchParams.prototype,
            "size",
        );
        Object.defineProperty(URLSearchParams.prototype, "size", {
            get: () => undefined,
            configurable: true,
        });
        try {
            const url = makeAuthorizeClient().getAuthorizeLink({
                type: "sign-out",
                sessions: [{ localId: 1, userId: "user-id" }],
            });

            expect(new URLSearchParams(url.hash.slice(1)).has("sessions")).toBe(
                true,
            );
        } finally {
            if (size) {
                Object.defineProperty(URLSearchParams.prototype, "size", size);
            }
        }
    });
});

describe("AuthorizeClient.parseCallbackUrl", () => {
    const key = new Uint8Array(32).fill(7);
    const getDto = (path: string) =>
        makeAuthorizeClient().parseCallbackUrl(
            new URL(`https://calendar.proton.me${path}`),
        )?.dto;
    const hash = (parameters: Record<string, string>) =>
        `#${new URLSearchParams({
            selector: "selector",
            sk: key.toBase64({ alphabet: "base64url" }),
            ...parameters,
        })}`;

    it("reads the fork from account's callback", () => {
        expect(
            getDto(
                `/login${hash({ state: "state", p: "1", tr: "0", pv: "3", source: "1" })}`,
            ),
        ).toEqual({
            state: "state",
            selector: "selector",
            key,
            persistent: true,
            trusted: false,
            payloadVersion: 3,
            source: 1,
        });
    });

    it.each([
        ["3", 3],
        ["", 0],
        ["4", 0],
        ["x", 0],
        // As a number, as the clients repo reads it
        ["01", 1],
    ])("reads source %o as %o, Proton when unknown", (source, expected) => {
        expect(getDto(`/login${hash({ source })}`)?.source).toBe(expected);
    });

    it.each([
        ["3", 3],
        ["2", 1],
        ["", 1],
    ])("reads payload version %o as %o", (pv, payloadVersion) => {
        expect(getDto(`/login${hash({ pv })}`)?.payloadVersion).toBe(
            payloadVersion,
        );
    });

    it.each([
        ["anywhere but /login", `/inbox${hash({})}`],
        ["without a selector", `/login${hash({ selector: "" })}`],
        ["without a key", `/login${hash({ sk: "" })}`],
        ["with a key that isn't base64url", `/login${hash({ sk: "!" })}`],
    ])("reads nothing %s", (_, path) => {
        expect(getDto(path)).toBeUndefined();
    });

    it("reads the fork at redirectUrl's path, where account sends it", () => {
        const authorizeClient = makeAuthorizeClient(
            undefined,
            new URL("https://calendar.proton.me/auth/callback"),
        );
        const parse = (path: string) =>
            authorizeClient.parseCallbackUrl(
                new URL(`https://calendar.proton.me${path}${hash({})}`),
            )?.dto.selector;

        expect(parse("/auth/callback")).toBe("selector");
        expect(parse("/login")).toBeUndefined();
    });
});

describe("AuthorizeClient.pullFork", () => {
    const pullFork = async (forkSecret: string | undefined) => {
        const fetch = vi.fn<
            (request: Request, init?: unknown) => Promise<Response>
        >(() => Promise.resolve(new Response(null, { status: 422 })));
        const authorizeClient = makeAuthorizeClient(
            fetch as unknown as typeof window.fetch,
        );
        const authorizeCallbackParameters = new AuthorizeCallbackParameters({
            state: "state-key",
            selector: "selector",
            key: new Uint8Array(32),
            persistent: false,
            trusted: false,
            payloadVersion: 3,
            source: 0,
        });

        await expect(
            authorizeClient.pullFork(authorizeCallbackParameters, forkSecret),
        ).rejects.toBeInstanceOf(AuthorizeUnprocessableError);

        expect(fetch).toHaveBeenCalledTimes(1);
        const request = fetch.mock.calls[0]?.[0];
        expect(request?.url).toBe("/auth/v4/sessions/forks/selector");
        expect(fetch.mock.calls[0]?.[1]).toEqual({
            policy: { service: ServiceType.Interactive },
        });
        return request;
    };

    it("proves the fork with the fork secret", async () => {
        const request = await pullFork("fork-secret");

        expect(request?.headers.get("x-pm-fork-secret")).toBe("fork-secret");
    });

    it("pulls the fork without a fork secret when it has none", async () => {
        const request = await pullFork(undefined);

        expect(request?.headers.has("x-pm-fork-secret")).toBe(false);
    });
});

describe("AuthorizeClient.pullFork access type and source", () => {
    const pullFork = (
        forkDto: Record<string, unknown>,
        source: SessionSource = SessionSource.Proton,
    ) => {
        const fetch = vi.fn<(request: Request) => Promise<Response>>(() =>
            Promise.resolve(
                Response.json({
                    Payload: "payload",
                    LocalID: 3,
                    UID: "uid",
                    AccessToken: "access-token",
                    RefreshToken: "refresh-token",
                    UserID: "user-id",
                    ...forkDto,
                }),
            ),
        );
        return makeAuthorizeClient(
            fetch as unknown as typeof window.fetch,
        ).pullFork(
            new AuthorizeCallbackParameters({
                state: "state-key",
                selector: "selector",
                key: new Uint8Array(32),
                persistent: false,
                trusted: false,
                payloadVersion: 3,
                source,
            }),
        );
    };

    it("returns the access type of the pulled fork", async () => {
        await expect(pullFork({ AccessType: 1 })).resolves.toMatchObject({
            session: { localId: 3, uid: "uid", accessTypeMask: 1 },
            accessToken: "access-token",
            refreshToken: "refresh-token",
        });
    });

    it("returns the source account sent with the fork", async () => {
        await expect(
            pullFork({ AccessType: 0 }, SessionSource.Saml),
        ).resolves.toMatchObject({ session: { source: SessionSource.Saml } });
    });
});

describe("AuthorizeClient offline key", () => {
    const offlineKey = { key: "offline-key", salt: "salt" };
    const makeClient = (offlineKey?: boolean) =>
        new AuthorizeClient({
            fetch: () =>
                Promise.resolve(
                    Response.json({
                        Payload: "payload",
                        LocalID: 3,
                        UID: "uid",
                        AccessToken: "access-token",
                        RefreshToken: "refresh-token",
                        UserID: "user-id",
                        AccessType: 0,
                    }),
                ),
            app: "proton-calendar",
            accountUrl: new URL("https://account.proton.me"),
            offlineKey,
        });
    const pullFork = (askedForIt: boolean) => {
        vi.mocked(decryptForkPayload).mockResolvedValueOnce({
            keyPassword: "key-password",
            offlineKey,
        });
        return makeClient(askedForIt).pullFork(
            new AuthorizeCallbackParameters({
                state: "state-key",
                selector: "selector",
                key: new Uint8Array(32),
                persistent: false,
                trusted: false,
                payloadVersion: 3,
                source: 0,
            }),
        );
    };

    it("asks account for it only when the app wants it", () => {
        expect(
            makeClient(true)
                .getAuthorizeLink({ type: "switch" })
                .searchParams.get("pt"),
        ).toBe("offline");
        expect(
            makeClient()
                .getAuthorizeLink({ type: "switch" })
                .searchParams.has("pt"),
        ).toBe(false);
    });

    it("keeps the fork's offline key only when the app asked for it", async () => {
        expect((await pullFork(true)).session.offlineKey).toEqual(offlineKey);
        expect((await pullFork(false)).session).not.toHaveProperty(
            "offlineKey",
        );
    });
});

describe("AuthorizeClient failed requests", () => {
    const respond = (status: number, body?: unknown) =>
        makeAuthorizeClient(() =>
            Promise.resolve(
                new Response(body === undefined ? null : JSON.stringify(body), {
                    status,
                }),
            ),
        );

    it.each([
        [422, { Code: 2501 }, AuthorizeUnprocessableError],
        [500, { Code: 500 }, AuthorizeError],
        // Without the fork's UID
        [200, {}, AuthorizeError],
    ])(
        "pullFork rejects a %i response with %o as %o",
        async (status, body, ErrorClass) => {
            const error = await captureRejection(
                respond(status, body).pullFork(
                    new AuthorizeCallbackParameters({
                        state: "state-key",
                        selector: "selector",
                        key: new Uint8Array(32),
                        persistent: false,
                        trusted: false,
                        payloadVersion: 3,
                        source: 0,
                    }),
                ),
            );

            expect((error as Error).constructor).toBe(ErrorClass);
            expect(error).toMatchObject({ status, json: body });
        },
    );

    it("rejects without a response as an AuthorizeError with status 0, e.g. offline", async () => {
        const offline = new TypeError("Failed to fetch");
        const authorizeClient = makeAuthorizeClient(() =>
            Promise.reject(offline),
        );
        const fork: PulledFork = {
            session: {
                localId: 3,
                uid: "uid",
                userId: "user-id",
                persistent: true,
                trusted: false,
                accessTypeMask: 0,
                source: 0,
                keyPassword: "key-password",
            },
            accessToken: "access-token",
            refreshToken: "refresh-token",
        };

        const errors = [
            await captureRejection(
                authorizeClient.pullFork(
                    new AuthorizeCallbackParameters({
                        state: "state-key",
                        selector: "selector",
                        key: new Uint8Array(32),
                        persistent: false,
                        trusted: false,
                        payloadVersion: 3,
                        source: 0,
                    }),
                ),
            ),
            await captureRejection(authorizeClient.setForkCookies(fork)),
        ];

        for (const error of errors) {
            expect((error as Error).constructor).toBe(AuthorizeError);
            expect(error).toMatchObject({ status: 0, cause: offline });
        }
    });

    it.each([
        [422, AuthorizeUnprocessableError],
        [500, AuthorizeError],
    ])(
        "setForkCookies rejects a %i response as %o",
        async (status, ErrorClass) => {
            const error = await captureRejection(
                respond(status).setForkCookies({
                    session: {
                        localId: 3,
                        uid: "uid",
                        userId: "user-id",
                        persistent: true,
                        trusted: false,
                        accessTypeMask: 0,
                        source: 0,
                        keyPassword: "key-password",
                    },
                    accessToken: "access-token",
                    refreshToken: "refresh-token",
                }),
            );

            expect((error as Error).constructor).toBe(ErrorClass);
            expect(error).toMatchObject({ status, json: {} });
        },
    );
});

describe("AuthorizeClient fork session", () => {
    const fork: PulledFork = {
        session: {
            localId: 3,
            uid: "uid",
            userId: "user-id",
            persistent: true,
            trusted: false,
            accessTypeMask: 0,
            source: 0,
            keyPassword: "key-password",
        },
        accessToken: "access-token",
        refreshToken: "refresh-token",
    };
    const setup = (response: () => Promise<Response>) => {
        const fetch = vi.fn<(request: Request) => Promise<Response>>(response);
        const authorizeClient = makeAuthorizeClient(
            fetch as unknown as typeof window.fetch,
        );
        const getRequest = () => fetch.mock.calls[0]?.[0];
        return { authorizeClient, getRequest };
    };

    it("sets the fork's cookies with its tokens", async () => {
        const { authorizeClient, getRequest } = setup(() =>
            Promise.resolve(Response.json({})),
        );

        await authorizeClient.setForkCookies(fork);

        expect(getRequest()?.url).toBe("/core/v4/auth/cookies");
        expect(getRequest()?.headers.get("x-pm-uid")).toBe("uid");
        expect(getRequest()?.headers.get("authorization")).toBe(
            "Bearer access-token",
        );
        // What Slim-API's CreateCookieInput takes
        expect(getRequest()?.body).toBe(
            JSON.stringify({
                ResponseType: "token",
                GrantType: "refresh_token",
                RefreshToken: "refresh-token",
                Persistent: 1,
            }),
        );
    });

    it("can't use the fork when its cookies are refused", async () => {
        const { authorizeClient } = setup(() =>
            Promise.resolve(new Response(null, { status: 422 })),
        );

        await expect(
            authorizeClient.setForkCookies(fork),
        ).rejects.toBeInstanceOf(AuthorizeUnprocessableError);
    });

    it("revokes only the fork's session, with its token", async () => {
        const { authorizeClient, getRequest } = setup(() =>
            Promise.reject(new Error("offline")),
        );

        await authorizeClient.revokeFork(fork);

        expect(getRequest()?.method).toBe("DELETE");
        expect(getRequest()?.url).toBe("/core/v4/auth?Child=1");
        expect(getRequest()?.headers.get("x-pm-uid")).toBe("uid");
        expect(getRequest()?.headers.get("authorization")).toBe(
            "Bearer access-token",
        );
    });
});
