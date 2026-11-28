/**
 * Shared by the unit tests only: `.dependency-cruiser.cjs` keeps the package's
 * code from importing it.
 */
import { vi } from "vitest";
import type { SessionDbDto } from "./session/session-store.ts";

/**
 * Node's global `Request` rejects the relative URLs the API is called with.
 * The code passes its `Request`s straight to the injected `fetch`, so this is
 * enough. Stub it with `vi.stubGlobal("Request", FakeRequest)`.
 */
export class FakeRequest {
    url: string;
    method: string;
    headers: Headers;
    body: BodyInit | null | undefined;
    constructor(input: string, init: RequestInit = {}) {
        this.url = input;
        this.method = init.method ?? "GET";
        this.headers = new Headers(init.headers ?? {});
        this.body = init.body;
    }
}

/** A saved session, with uid `uid-<localId>` and user id `user-<localId>` */
export const makeDbDto = (
    localId: number,
    usedAt = 1000,
    persistedAt = 500,
): SessionDbDto => ({
    data: {
        localId,
        uid: `uid-${localId}`,
        persistent: true,
        trusted: true,
        accessTypeMask: 0,
        source: 0,
        userId: `user-${localId}`,
        payload: new Uint8Array([1, 2, 3]),
    },
    meta: { persistedAt, usedAt },
});

/** Replaces `sessionStorage` with the returned map */
export const stubSessionStorage = () => {
    const storage = new Map<string, string>();
    vi.stubGlobal("sessionStorage", {
        getItem: (key: string) => storage.get(key) ?? null,
        setItem: (key: string, value: string) => storage.set(key, value),
        removeItem: (key: string) => storage.delete(key),
    });
    return storage;
};

/** What `promise` rejects with, e.g. to check its class and fields */
export const captureRejection = async (
    promise: Promise<unknown>,
): Promise<unknown> => {
    try {
        await promise;
    } catch (error) {
        return error;
    }
    throw new Error("Expected promise to reject, but it resolved");
};
