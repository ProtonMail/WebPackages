import {
    describe,
    it,
    expect,
    expectTypeOf,
    beforeEach,
    afterEach,
    vi,
} from "vitest";
import "fake-indexeddb/auto";
import {
    encryptData,
    generateKey,
    importKey,
} from "@protontech/crypto/subtle/aesGcm.ts";
import type { ProtonFetch } from "@protontech/fetch/fetch.ts";
import type { CookieStorage } from "@protontech/web-utils/cookie-storage.ts";
import { AccountClient } from "./account-client.ts";
import { GetSessionError, type GetSessionResult } from "./session-resolver.ts";
import { AuthorizeState } from "../authorize/authorize-client.ts";
import { SessionDb } from "../session/session-db.ts";
import { generateForkSecret } from "../authorize/fork-secret.ts";
import {
    captureRejection,
    FakeRequest,
    makeDbDto,
    stubSessionStorage,
} from "../test-helpers.ts";

// The fork secret's crypto has its own tests
vi.mock("../authorize/fork-secret.ts", () => ({ generateForkSecret: vi.fn() }));

let storage: Map<string, string>;

beforeEach(() => {
    vi.stubGlobal("Request", FakeRequest);
    indexedDB = new IDBFactory();
    vi.mocked(generateForkSecret).mockReset().mockResolvedValue({
        forkSecret: "fork-secret",
        forkChallenge: "fork-challenge",
    });
    storage = stubSessionStorage();
});

afterEach(() => {
    vi.unstubAllGlobals();
});

const makeAccountClient = () => {
    const fetch = vi.fn<(request: Request) => Promise<Response>>(() =>
        Promise.resolve(new Response(null, { status: 200 })),
    );
    const accountClient = new AccountClient({
        fetch: fetch as unknown as typeof window.fetch,
        // Without an iaas cookie
        cookieStorage: {
            getCookie: () => undefined,
            setCookie: () => {},
        } as unknown as CookieStorage,
        url: new URL("https://calendar.proton.me/u/0/"),
        app: "proton-calendar",
        accountUrl: new URL("https://account.proton.me"),
        redirectUrl: new URL("https://calendar.proton.me/"),
    });
    return { accountClient, fetch };
};

const saveSession = (localId: number) =>
    new SessionDb().save(makeDbDto(localId));

/** The sessions the URL signs out at account, as account reads them */
const getSignedOutSessions = (url: URL): unknown => {
    const sessions = new URLSearchParams(url.hash.slice(1)).get("sessions");
    return (
        sessions &&
        JSON.parse(
            new TextDecoder().decode(
                Uint8Array.fromBase64(sessions, { alphabet: "base64url" }),
            ),
        )
    );
};

describe("AccountClient options", () => {
    it("are what the README passes", () => {
        expectTypeOf<
            ConstructorParameters<typeof AccountClient>[0]
        >().branded.toEqualTypeOf<{
            fetch: ProtonFetch["fetch"];
            cookieStorage: CookieStorage;
            url: URL;
            app: `proton-${string}`;
            accountUrl: URL;
            redirectUrl?: URL;
        }>();
    });
});

describe("AccountClient.session.get from a fork", () => {
    /** A fork for local id 4 from account, as the callback URL brings it */
    const makeFork = async () => {
        const key = generateKey();
        const payload = await encryptData(
            await importKey(key),
            new TextEncoder().encode(
                JSON.stringify({
                    type: "default",
                    keyPassword: "key-password",
                }),
            ),
            new TextEncoder().encode("fork"),
        );
        const hash = new URLSearchParams({
            selector: "selector",
            sk: key.toBase64({ alphabet: "base64url" }),
            state: "state",
            p: "1",
            tr: "0",
            pv: "3",
        });
        return {
            url: new URL(`https://calendar.proton.me/login#${hash}`),
            pullForkResponse: {
                UID: "fork-uid",
                LocalID: 4,
                UserID: "user-4",
                AccessToken: "access-token",
                RefreshToken: "refresh-token",
                Payload: payload.toBase64(),
                AccessType: 0,
            },
        };
    };

    it("revokes the saved session it replaces, even one the API couldn't check", async () => {
        vi.stubGlobal("window", { name: "" });
        const { url, pullForkResponse } = await makeFork();
        const fetch = vi.fn((request: Request) => {
            const route = `${request.method} ${request.url}`;
            if (route === "get /auth/v4/sessions/forks/selector") {
                return Promise.resolve(Response.json(pullForkResponse));
            }
            // Session 4, saved before, can't be checked for now
            if (route === "get /auth/v4/sessions/local/key") {
                return Promise.resolve(new Response(null, { status: 503 }));
            }
            return Promise.resolve(Response.json({}));
        });
        const accountClient = new AccountClient({
            fetch: fetch as unknown as typeof window.fetch,
            cookieStorage: {
                getCookie: () => undefined,
                setCookie: () => {},
            } as unknown as CookieStorage,
            url,
            app: "proton-calendar",
            accountUrl: new URL("https://account.proton.me"),
        });
        await saveSession(4);

        const result = await accountClient.session.get({ url, data: null });

        expect(result.type === "authenticated" && result.session.uid).toBe(
            "fork-uid",
        );
        expect(
            fetch.mock.calls
                .map(([request]) => request)
                .filter(({ method }) => method === "DELETE")
                .map((request) => request.headers.get("x-pm-uid")),
        ).toEqual(["uid-4"]);
    });
});

describe("AccountClient.session.get offline", () => {
    it("rejects with a GetSessionError, and keeps the saved session", async () => {
        const offline = new TypeError("Failed to fetch");
        const accountClient = new AccountClient({
            fetch: () => Promise.reject(offline),
            cookieStorage: {
                getCookie: () => undefined,
                setCookie: () => {},
            } as unknown as CookieStorage,
            url: new URL("https://calendar.proton.me/u/4/"),
            app: "proton-calendar",
            accountUrl: new URL("https://account.proton.me"),
        });
        await saveSession(4);

        const error = await captureRejection(
            accountClient.session.get({
                url: new URL("https://calendar.proton.me/"),
                localId: 4,
                data: null,
            }),
        );

        expect(error).toBeInstanceOf(GetSessionError);
        expect((error as Error).message).toBe("Network error: no response");
        expect((error as Error).cause).toMatchObject({
            status: 0,
            cause: offline,
        });
        expect(await new SessionDb().get(4)).toBeDefined();
    });
});

describe("AccountClient.session.get data", () => {
    it("is optional, and comes back typed as the app passed it", () => {
        const { accountClient } = makeAccountClient();
        const url = new URL("https://calendar.proton.me/");

        expectTypeOf(accountClient.session.get({ url })).toEqualTypeOf<
            Promise<GetSessionResult<null>>
        >();
        expectTypeOf(
            accountClient.session.get({ url, data: { href: url.href } }),
        ).toEqualTypeOf<Promise<GetSessionResult<{ href: string }>>>();
    });

    it("keeps no data in this tab without it, when the user goes to account", async () => {
        const { accountClient } = makeAccountClient();

        const result = await accountClient.session.get({
            url: new URL("https://calendar.proton.me/"),
        });

        if (result.type !== "unauthorized") {
            throw new Error("expected unauthorized result");
        }
        expect(
            AuthorizeState.read(
                result.authorizeUrl.searchParams.get("state") ?? "",
            ),
        ).toEqual(new AuthorizeState(null, "fork-secret"));
    });
});

describe("AccountClient.authorize.createUrl", () => {
    it("requests a fork for the app, bound to a fork secret kept with the data", async () => {
        const { accountClient } = makeAccountClient();

        const url = await accountClient.authorize.createUrl(
            { type: "add-account" },
            { returnTo: "/inbox" },
        );

        expect(`${url.origin}${url.pathname}`).toBe(
            "https://account.proton.me/authorize",
        );
        expect(url.searchParams.get("app")).toBe("proton-calendar");
        expect(url.searchParams.get("redirectUrl")).toBe(
            "https://calendar.proton.me/",
        );
        expect(url.searchParams.get("t")).toBe("3");
        expect(url.searchParams.get("forkChallenge")).toBe("fork-challenge");
        expect(
            AuthorizeState.read(url.searchParams.get("state") ?? ""),
        ).toEqual(new AuthorizeState({ returnTo: "/inbox" }, "fork-secret"));
    });
});

describe("AccountClient.authorize.getLink", () => {
    it("links to account for the app, without binding the fork", () => {
        const { accountClient } = makeAccountClient();

        const url = accountClient.authorize.getLink({ type: "switch" });

        expect(`${url.origin}${url.pathname}`).toBe(
            "https://account.proton.me/authorize",
        );
        expect(url.searchParams.get("app")).toBe("proton-calendar");
        expect(url.searchParams.get("t")).toBe("1");
        expect(url.searchParams.has("forkChallenge")).toBe(false);
        expect(storage.size).toBe(0);
    });
});

describe("AccountClient.session.signOut", () => {
    it("revokes the session and signs its user out at account", async () => {
        const { accountClient, fetch } = makeAccountClient();
        await saveSession(4);

        const url = await accountClient.session.signOut({
            type: "signOut",
            localId: 4,
        });

        expect(await new SessionDb().get(4)).toBeUndefined();
        const request = fetch.mock.calls[0]?.[0];
        expect(request?.method).toBe("DELETE");
        expect(request?.headers.get("x-pm-uid")).toBe("uid-4");
        expect(url.searchParams.get("reason")).toBe("signout");
        expect(url.searchParams.get("t")).toBe("1");
        expect(getSignedOutSessions(url)).toEqual([{ l: 4, id: "user-4" }]);
        // Account forks the session the user picks next back to this tab
        expect(url.searchParams.get("forkChallenge")).toBe("fork-challenge");
        expect(
            AuthorizeState.read(url.searchParams.get("state") ?? ""),
        ).toEqual(new AuthorizeState(null, "fork-secret"));
    });

    it("still signs out at account without the session", async () => {
        const { accountClient } = makeAccountClient();

        const url = await accountClient.session.signOut({
            type: "signOut",
            localId: 4,
        });

        expect(url.searchParams.get("reason")).toBe("signout");
        expect(getSignedOutSessions(url)).toBeNull();
    });

    it.each([
        ["with", "user@proton.me"],
        ["without", undefined],
    ])(
        "drops an unauthorized session, for account to fork again, %s its email",
        async (_, email) => {
            const { accountClient, fetch } = makeAccountClient();
            await saveSession(4);

            const url = await accountClient.session.signOut({
                type: "unauthorized",
                localId: 4,
                email,
            });

            expect(await new SessionDb().get(4)).toBeUndefined();
            // The API no longer accepts it anyway
            expect(fetch).not.toHaveBeenCalled();
            expect(url.searchParams.get("reason")).toBe("expired");
            // Account forks it again if it still has it, or picks by email
            expect(url.searchParams.get("u")).toBe("4");
            expect(url.searchParams.has("t")).toBe(false);
            expect(url.searchParams.get("email")).toBe(email ?? null);
            expect(
                AuthorizeState.read(url.searchParams.get("state") ?? ""),
            ).toEqual(new AuthorizeState(null, "fork-secret"));
        },
    );
});
