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
import { LegacySessionStore } from "../legacy/legacy-session-store.ts";
import { SessionErrorCode } from "../session/session-persistence.ts";
import { generateForkSecret } from "../authorize/fork-secret.ts";
import { SessionSource } from "../session/session-source.ts";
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

const makeAccountClient = (iaasLocalIds?: number[]) => {
    const fetch = vi.fn<(request: Request) => Promise<Response>>(() =>
        Promise.resolve(new Response(null, { status: 200 })),
    );
    const accountClient = new AccountClient({
        fetch: fetch as unknown as typeof window.fetch,
        // Without an iaas cookie, unless given
        cookieStorage: {
            getCookie: () =>
                iaasLocalIds &&
                new TextEncoder()
                    .encode(JSON.stringify(iaasLocalIds))
                    .toBase64({ alphabet: "base64url" }),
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
            legacyStorage?: boolean;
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

    it("with legacyStorage, saves the session as the clients repo does, restores it from there, and signs it out", async () => {
        vi.stubGlobal("window", { name: "" });
        const items = new Map<string, string>();
        vi.stubGlobal("localStorage", {
            get length() {
                return items.size;
            },
            key: (index: number) => [...items.keys()][index] ?? null,
            getItem: (key: string) => items.get(key) ?? null,
            setItem: (key: string, value: string) => items.set(key, value),
            removeItem: (key: string) => items.delete(key),
        });
        const { url, pullForkResponse } = await makeFork();
        // The API keeps the client key the session is saved with
        let clientKey: string | undefined;
        const fetch = vi.fn((request: Request) => {
            const route = `${request.method} ${request.url}`;
            if (route === "get /auth/v4/sessions/forks/selector") {
                return Promise.resolve(Response.json(pullForkResponse));
            }
            if (route === "put /auth/v4/sessions/local/key") {
                clientKey = (
                    JSON.parse(request.body as unknown as string) as {
                        Key: string;
                    }
                ).Key;
            }
            if (route === "get /auth/v4/sessions/local/key") {
                return Promise.resolve(Response.json({ ClientKey: clientKey }));
            }
            return Promise.resolve(Response.json({}));
        });
        const makeClient = (url: URL) =>
            new AccountClient({
                fetch: fetch as unknown as typeof window.fetch,
                cookieStorage: {
                    getCookie: () => undefined,
                    setCookie: () => {},
                } as unknown as CookieStorage,
                url,
                app: "proton-calendar",
                accountUrl: new URL("https://account.proton.me"),
                legacyStorage: true,
            });

        const forked = await makeClient(url).session.get({ url, data: null });

        expect(forked.type).toBe("authenticated");
        expect(JSON.parse(items.get("ps-4") ?? "")).toMatchObject({
            UID: "fork-uid",
            UserID: "user-4",
            payloadVersion: 3,
            payloadType: "default",
        });
        expect(items.get("llid")).toBe("4");
        expect(await new SessionDb().getAll()).toEqual([]);

        // Another tab, without this one's tab cache
        vi.stubGlobal("window", { name: "" });
        const tabUrl = new URL("https://calendar.proton.me/u/4/");
        const tab = makeClient(tabUrl);
        const restored = await tab.session.get({
            url: tabUrl,
            localId: 4,
            data: null,
        });

        expect(
            restored.type === "authenticated" && restored.session,
        ).toMatchObject({
            localId: 4,
            uid: "fork-uid",
            keyPassword: "key-password",
        });
        // From ps-4, with the client key the API kept
        expect(
            fetch.mock.calls.filter(
                ([request]) =>
                    `${request.method} ${request.url}` ===
                    "get /auth/v4/sessions/local/key",
            ),
        ).toHaveLength(1);
        await tab.session.signOut({ type: "signOut", localId: 4 });
        expect(items.has("ps-4")).toBe(false);
    });
});

describe("AccountClient with legacyStorage", () => {
    it("falls back to the last used session only, as the clients repo does", async () => {
        vi.stubGlobal("window", { name: "" });
        const items = new Map<string, string>();
        const storage = {
            get length() {
                return items.size;
            },
            key: (index: number) => [...items.keys()][index] ?? null,
            getItem: (key: string) => items.get(key) ?? null,
            setItem: (key: string, value: string) => items.set(key, value),
            removeItem: (key: string) => items.delete(key),
        } as unknown as Storage;
        vi.stubGlobal("localStorage", storage);
        const clientKey = generateKey();
        const store = new LegacySessionStore({ storage });
        for (const localId of [4, 5]) {
            await store.save({
                data: {
                    localId,
                    uid: `uid-${localId}`,
                    userId: `user-${localId}`,
                    persistent: true,
                    trusted: false,
                    accessTypeMask: 0,
                    source: 0,
                    ...(await store.encryptSecrets(await importKey(clientKey), {
                        keyPassword: "key-password",
                    })),
                },
                meta: { persistedAt: localId, usedAt: localId },
            });
        }
        items.set("llid", "5");
        // Session 5, the last used, is gone from account and the API
        const fetch = vi.fn((request: Request) =>
            Promise.resolve(
                request.headers.get("x-pm-uid") === "uid-5"
                    ? new Response(null, { status: 401 })
                    : Response.json({ ClientKey: clientKey.toBase64() }),
            ),
        );
        const url = new URL("https://calendar.proton.me/");
        const accountClient = new AccountClient({
            fetch: fetch as unknown as typeof window.fetch,
            cookieStorage: {
                getCookie: () =>
                    new TextEncoder()
                        .encode(JSON.stringify([4]))
                        .toBase64({ alphabet: "base64url" }),
                setCookie: () => {},
            } as unknown as CookieStorage,
            url,
            app: "proton-calendar",
            accountUrl: new URL("https://account.proton.me"),
            legacyStorage: true,
        });

        const result = await accountClient.session.get({ url, data: null });

        // Falling back to every saved session account lists, it'd be 4
        expect(result.type).toBe("unauthorized");
        expect(
            fetch.mock.calls.map(([request]) =>
                request.headers.get("x-pm-uid"),
            ),
        ).toEqual(["uid-5"]);
    });
});

/** The API: forks to local id 4, and the client key of each session */
const makeApi = () => {
    const forks = new Map<string, unknown>();
    const clientKeys = new Map<string, string>();
    const fetch = vi.fn((request: Request) => {
        const uid = request.headers.get("x-pm-uid") ?? "";
        const route = `${request.method} ${request.url}`;
        if (route.startsWith("get /auth/v4/sessions/forks/")) {
            return Promise.resolve(
                Response.json(forks.get(request.url.split("/").at(-1) ?? "")),
            );
        }
        if (route === "put /auth/v4/sessions/local/key") {
            const { Key } = JSON.parse(request.body as unknown as string) as {
                Key: string;
            };
            clientKeys.set(uid, Key);
        }
        if (route === "get /auth/v4/sessions/local/key") {
            return Promise.resolve(
                Response.json({ ClientKey: clientKeys.get(uid) }),
            );
        }
        return Promise.resolve(Response.json({}));
    });
    /** A fork of session `uid` to local id 4, and its callback URL */
    const fork = async (uid: string, payload: unknown) => {
        const key = generateKey();
        const encrypted = await encryptData(
            await importKey(key),
            new TextEncoder().encode(JSON.stringify(payload)),
            new TextEncoder().encode("fork"),
        );
        forks.set(uid, {
            UID: uid,
            LocalID: 4,
            UserID: "user-4",
            AccessToken: "access-token",
            RefreshToken: "refresh-token",
            Payload: encrypted.toBase64(),
            AccessType: 0,
        });
        const hash = new URLSearchParams({
            selector: uid,
            sk: key.toBase64({ alphabet: "base64url" }),
            state: "state",
            p: "1",
            tr: "0",
            pv: "3",
        });
        return new URL(`https://calendar.proton.me/login#${hash}`);
    };
    return { fetch, fork };
};

/** Nothing in sessionStorage or window.name, as in a new tab */
const newTab = () => {
    storage.clear();
    vi.stubGlobal("window", { name: "" });
};

const getSession = async (accountClient: AccountClient, url: URL) => {
    const result = await accountClient.session.get({ url, localId: 4 });
    if (result.type !== "authenticated") {
        throw new Error("Expected a session");
    }
    return result.session;
};

const u4 = new URL("https://calendar.proton.me/u/4/");

/** An app client on the API `makeApi` fakes */
const makeApiClient = (fetch: (request: Request) => Promise<Response>) =>
    new AccountClient({
        fetch: fetch as unknown as typeof window.fetch,
        cookieStorage: {
            getCookie: () => undefined,
            setCookie: () => {},
        } as unknown as CookieStorage,
        url: new URL("https://calendar.proton.me/"),
        app: "proton-calendar",
        accountUrl: new URL("https://account.proton.me"),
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

describe("AccountClient.session.on removed", () => {
    it("hears accounts.list drop a saved session the API no longer accepts", async () => {
        const realSetTimeout = globalThis.setTimeout;
        // The cleanup waits 2s after each session it checks
        vi.stubGlobal("setTimeout", (callback: () => void) =>
            realSetTimeout(callback, 0),
        );
        const { accountClient, fetch } = makeAccountClient();
        fetch.mockImplementation((request) =>
            Promise.resolve(
                request.url === "/auth/v4/sessions/local"
                    ? Response.json({ Sessions: [] })
                    : new Response(null, { status: 401 }),
            ),
        );
        await saveSession(4);
        const removed = new Promise((resolve) => {
            accountClient.session.on("removed", resolve);
        });

        expect(await accountClient.accounts.list()).toEqual([]);

        expect(await removed).toEqual({
            localId: 4,
            userId: "user-4",
            uid: "uid-4",
            reason: "unauthorized",
        });
        expect(await new SessionDb().get(4)).toBeUndefined();
    });
});

describe("AccountClient.session.signOut", () => {
    it("revokes the session and signs its user out at account", async () => {
        const { accountClient, fetch } = makeAccountClient();
        const removed = vi.fn();
        accountClient.session.on("removed", removed);
        await saveSession(4);

        const url = await accountClient.session.signOut({
            type: "signOut",
            localId: 4,
        });

        expect(await new SessionDb().get(4)).toBeUndefined();
        expect(removed).toHaveBeenCalledExactlyOnceWith({
            localId: 4,
            userId: "user-4",
            uid: "uid-4",
            reason: "signOut",
        });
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

    it("clears account's device recovery data if asked", async () => {
        const { accountClient } = makeAccountClient();
        await saveSession(4);

        const url = await accountClient.session.signOut({
            type: "signOut",
            localId: 4,
            clearDeviceRecovery: true,
        });

        expect(url.searchParams.get("clear-recovery")).toBe("true");
        expect(url.searchParams.has("type")).toBe(false);
    });

    it("signs every account out: revokes those saved here, and has account revoke the ones it lists", async () => {
        const { accountClient, fetch } = makeAccountClient([4, 5, 6]);
        fetch.mockImplementation((request) =>
            Promise.resolve(
                request.url === "/auth/v4/sessions/local"
                    ? Response.json({
                          Sessions: [4, 6].map((localId) => ({
                              LocalID: localId,
                              UserID: `user-${localId}`,
                          })),
                      })
                    : new Response(null, { status: 200 }),
            ),
        );
        await saveSession(4);
        await saveSession(5);

        const url = await accountClient.session.signOut({
            type: "signOut",
            localId: 4,
            all: true,
        });

        expect(await new SessionDb().getAll()).toEqual([]);
        expect(
            fetch.mock.calls
                .map(([request]) => request)
                .filter(({ method }) => method === "DELETE")
                .map(({ headers }) => headers.get("x-pm-uid") ?? "")
                .sort((a, b) => a.localeCompare(b)),
        ).toEqual(["uid-4", "uid-5"]);
        expect(url.searchParams.get("reason")).toBe("signout");
        expect(url.searchParams.get("type")).toBe("all");
        expect(url.searchParams.has("clear-recovery")).toBe(false);
        expect(getSignedOutSessions(url)).toEqual([
            { l: 4, id: "user-4" },
            { l: 5, id: "user-5" },
            { l: 6, id: "user-6" },
        ]);
    });

    it("signs every account saved here out when account's list can't be had", async () => {
        const { accountClient, fetch } = makeAccountClient([4]);
        fetch.mockImplementation((request) =>
            request.url === "/auth/v4/sessions/local"
                ? Promise.reject(new TypeError("Failed to fetch"))
                : Promise.resolve(new Response(null, { status: 200 })),
        );
        await saveSession(4);

        const url = await accountClient.session.signOut({
            type: "signOut",
            localId: 4,
            all: true,
            clearDeviceRecovery: true,
        });

        expect(await new SessionDb().get(4)).toBeUndefined();
        expect(getSignedOutSessions(url)).toEqual([{ l: 4, id: "user-4" }]);
        expect(url.searchParams.get("type")).toBe("all");
        expect(url.searchParams.get("clear-recovery")).toBe("true");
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
            const removed = vi.fn();
            accountClient.session.on("removed", removed);
            await saveSession(4);

            const url = await accountClient.session.signOut({
                type: "unauthorized",
                localId: 4,
                email,
            });

            expect(await new SessionDb().get(4)).toBeUndefined();
            // Account usually forks the same user back: the app may keep their data
            expect(removed).toHaveBeenCalledExactlyOnceWith({
                localId: 4,
                userId: "user-4",
                uid: "uid-4",
                reason: "unauthorized",
            });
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

    it("keeps the data of an unauthorized session for session.get, once account forks it again", async () => {
        const { accountClient } = makeAccountClient();
        await saveSession(4);

        const url = await accountClient.session.signOut({
            type: "unauthorized",
            localId: 4,
            data: { href: "https://calendar.proton.me/week" },
        });

        expect(
            AuthorizeState.read(url.searchParams.get("state") ?? ""),
        ).toEqual(
            new AuthorizeState(
                { href: "https://calendar.proton.me/week" },
                "fork-secret",
            ),
        );
    });
});

describe("AccountClient.session.updateKeyPassword", () => {
    const newOfflineKey = {
        key: generateKey().toBase64(),
        salt: generateKey().toBase64(),
    };

    beforeEach(() => {
        newTab();
    });

    it("saves the new key password, for this tab and wherever the session is restored", async () => {
        const api = makeApi();
        const accountClient = makeApiClient(api.fetch);
        const session = await getSession(
            accountClient,
            await api.fork("session-uid", {
                type: "default",
                keyPassword: "old-key-password",
            }),
        );

        const updated = await accountClient.session.updateKeyPassword(session, {
            keyPassword: "new-key-password",
            offlineKey: newOfflineKey,
        });

        expect(updated).toEqual({
            ...session,
            keyPassword: "new-key-password",
            offlineKey: newOfflineKey,
            clientKey: updated.clientKey,
            persistedAt: updated.persistedAt,
        });
        // Saved again
        expect(updated.persistedAt).toBeGreaterThanOrEqual(session.persistedAt);
        // The old client key encrypts the old key password
        expect(updated.clientKey).not.toBe(session.clientKey);
        // This tab, from its own copy
        expect(await getSession(accountClient, u4)).toEqual(updated);
        newTab();
        // Another tab, with the new client key from the API
        expect(await getSession(makeApiClient(api.fetch), u4)).toEqual(updated);
        // Still the same session
        expect(
            api.fetch.mock.calls.some(
                ([request]) => request.method === "DELETE",
            ),
        ).toBe(false);
    });

    it("drops the offline key of the old password when the app has none", async () => {
        const api = makeApi();
        const accountClient = makeApiClient(api.fetch);
        const session = await accountClient.session.updateKeyPassword(
            await getSession(
                accountClient,
                await api.fork("session-uid", {
                    type: "default",
                    keyPassword: "old-key-password",
                }),
            ),
            { keyPassword: "key-password", offlineKey: newOfflineKey },
        );
        expect(session.offlineKey).toEqual(newOfflineKey);

        const updated = await accountClient.session.updateKeyPassword(session, {
            keyPassword: "new-key-password",
        });

        expect(updated.offlineKey).toBeUndefined();
        newTab();
        expect(await getSession(makeApiClient(api.fetch), u4)).toEqual(updated);
    });

    it("rejects, and keeps the session saved at its local id since, when it's another one", async () => {
        const api = makeApi();
        const accountClient = makeApiClient(api.fetch);
        const session = await getSession(
            accountClient,
            await api.fork("session-uid", {
                type: "default",
                keyPassword: "old-key-password",
            }),
        );
        // e.g. another user signed in at local id 4 in another tab
        const other = await getSession(
            makeApiClient(api.fetch),
            await api.fork("other-uid", {
                type: "default",
                keyPassword: "other-key-password",
            }),
        );

        const error = await captureRejection(
            accountClient.session.updateKeyPassword(session, {
                keyPassword: "new-key-password",
            }),
        );

        expect(error).toMatchObject({
            code: SessionErrorCode.SessionNotFound,
            localId: 4,
        });
        newTab();
        expect(await getSession(makeApiClient(api.fetch), u4)).toEqual(other);
    });
});

describe("AccountClient.session.save and findSaved", () => {
    /** A member's session, as the app gets it by signing in as them */
    const member = {
        localId: 7,
        uid: "member-uid",
        userId: "member-id",
        persistent: true,
        trusted: false,
        accessTypeMask: 0,
        source: 0,
        keyPassword: "member-key-password",
    } as const;
    const u7 = new URL("https://calendar.proton.me/u/7/");

    beforeEach(() => {
        newTab();
    });

    /** This tab signed in at local id 4 from a fork, then saved the member's session */
    const saveMember = async (api = makeApi()) => {
        const accountClient = makeApiClient(api.fetch);
        const own = await getSession(
            accountClient,
            await api.fork("session-uid", {
                type: "default",
                keyPassword: "key-password",
            }),
        );
        // Later than this tab's session was last used
        await new Promise((resolve) => {
            setTimeout(resolve, 5);
        });
        const saved = await accountClient.session.save(member);
        return { api, accountClient, own, saved };
    };

    it("saves a session the app got itself, which session.get returns at its local id", async () => {
        const { api, accountClient, saved } = await saveMember();

        expect(saved).toEqual({
            ...member,
            clientKey: saved.clientKey,
            persistedAt: saved.persistedAt,
        });
        // When it was saved, as the saved sessions list it
        expect(
            (await accountClient.accounts.listSaved()).find(
                ({ localId }) => localId === 7,
            )?.persistedAt,
        ).toBe(saved.persistedAt);
        newTab();
        const result = await makeApiClient(api.fetch).session.get({
            url: u7,
            localId: 7,
        });
        expect(result).toMatchObject({ type: "authenticated", session: saved });
    });

    const root = new URL("https://calendar.proton.me/");

    it("doesn't make the saved session this tab's", async () => {
        const { accountClient, own } = await saveMember();

        // Without a local id: this tab's session first
        expect(await accountClient.session.get({ url: root })).toMatchObject({
            type: "authenticated",
            session: own,
        });
    });

    it("doesn't make the saved session the last used one", async () => {
        const { api, own } = await saveMember();
        newTab();

        // Without a local id in a new tab: the last used session first
        expect(
            await makeApiClient(api.fetch).session.get({ url: root }),
        ).toMatchObject({ type: "authenticated", session: own });
    });

    it("finds the user's saved session the API still accepts, without making it this tab's", async () => {
        const { accountClient, own, saved } = await saveMember();

        expect(
            await accountClient.session.findSaved({
                userId: "member-id",
                accessTypeMask: 0,
                sources: [SessionSource.Proton, SessionSource.Saml],
            }),
        ).toEqual(saved);
        expect(await getSession(accountClient, u4)).toEqual(own);
    });

    it.each<
        [string, Partial<Parameters<AccountClient["session"]["findSaved"]>[0]>]
    >([
        ["another access type", { accessTypeMask: 1 }],
        ["another source", { sources: [SessionSource.Oauth] }],
        ["another user", { userId: "other-id" }],
    ])("finds no saved session with %s", async (_, filter) => {
        const { accountClient } = await saveMember();

        expect(
            await accountClient.session.findSaved({
                userId: "member-id",
                accessTypeMask: 0,
                ...filter,
            }),
        ).toBeUndefined();
    });

    it("finds no saved session the API refuses, and forgets it", async () => {
        const api = makeApi();
        await saveMember(api);
        const { fetch } = api;
        const refusing = vi.fn((request: Request) =>
            request.headers.get("x-pm-uid") === "member-uid"
                ? Promise.resolve(new Response(null, { status: 401 }))
                : fetch(request),
        );
        newTab();
        const refused = makeApiClient(refusing);

        expect(
            await refused.session.findSaved({
                userId: "member-id",
                accessTypeMask: 0,
            }),
        ).toBeUndefined();
        expect(
            await makeApiClient(fetch).session.get({ url: u7, localId: 7 }),
        ).toMatchObject({ type: "unauthorized" });
    });
});

describe("AccountClient.session.unlock", () => {
    beforeEach(() => {
        newTab();
    });

    it("unlocks a saved session with the API, without making it this tab's", async () => {
        const api = makeApi();
        const accountClient = makeApiClient(api.fetch);
        const own = await getSession(
            accountClient,
            await api.fork("session-uid", {
                type: "default",
                keyPassword: "key-password",
            }),
        );
        const member = await accountClient.session.save({
            localId: 7,
            uid: "member-uid",
            userId: "member-id",
            persistent: true,
            trusted: false,
            accessTypeMask: 0,
            source: 0,
            keyPassword: "member-key-password",
        });

        expect(await accountClient.session.unlock(7)).toEqual(member);
        // This tab\'s session first, without a local id
        expect(
            await accountClient.session.get({
                url: new URL("https://calendar.proton.me/"),
            }),
        ).toMatchObject({ type: "authenticated", session: own });
    });

    it.each([
        [
            "none is saved there",
            () => Promise.resolve(Response.json({})),
            SessionErrorCode.SessionNotFound,
            5,
        ],
        [
            "the API refuses it",
            () => Promise.resolve(new Response(null, { status: 401 })),
            SessionErrorCode.SessionExpired,
            4,
        ],
        [
            "the API doesn't answer",
            () => Promise.reject(new TypeError("Failed to fetch")),
            SessionErrorCode.Network,
            4,
        ],
    ])("rejects when %s", async (_, fetchKey, code, localId) => {
        const api = makeApi();
        await getSession(
            makeApiClient(api.fetch),
            await api.fork("session-uid", {
                type: "default",
                keyPassword: "key-password",
            }),
        );
        newTab();
        const accountClient = makeApiClient((request) =>
            request.url.includes("/sessions/local/key")
                ? fetchKey()
                : api.fetch(request),
        );

        expect(
            await captureRejection(accountClient.session.unlock(localId)),
        ).toMatchObject({ code, localId });
    });
});

describe("AccountClient.session.on saved", () => {
    beforeEach(() => {
        newTab();
    });

    it("tells when a session is saved: from a fork, by save, and again with a new key password", async () => {
        const api = makeApi();
        const accountClient = makeApiClient(api.fetch);
        const saved = vi.fn();
        accountClient.session.on("saved", saved);

        const session = await getSession(
            accountClient,
            await api.fork("session-uid", {
                type: "default",
                keyPassword: "key-password",
            }),
        );
        await accountClient.session.save({
            localId: 7,
            uid: "member-uid",
            userId: "member-id",
            persistent: true,
            trusted: false,
            accessTypeMask: 0,
            source: 0,
            keyPassword: "member-key-password",
        });
        await accountClient.session.updateKeyPassword(session, {
            keyPassword: "new-key-password",
        });

        expect(saved.mock.calls).toEqual([
            [
                {
                    localId: session.localId,
                    userId: session.userId,
                    uid: session.uid,
                },
            ],
            [{ localId: 7, userId: "member-id", uid: "member-uid" }],
            // The same session, under a new client key
            [
                {
                    localId: session.localId,
                    userId: session.userId,
                    uid: session.uid,
                },
            ],
        ]);
    });
});
