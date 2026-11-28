import { describe, it, expect, vi } from "vitest";
import { AccountSessionsCookie } from "./account-sessions-cookie.ts";
import type { CookieStorage } from "@protontech/web-utils/cookie-storage.ts";

const listLocalIds = (items: unknown) => {
    const value = new TextEncoder()
        .encode(JSON.stringify(items))
        .toBase64({ alphabet: "base64url", omitPadding: true });
    const cookieStorage = {
        getCookie: () => value,
    } as unknown as CookieStorage;
    return new AccountSessionsCookie({
        cookieStorage,
        domain: "proton.me",
    }).listLocalIds();
};

describe("AccountSessionsCookie.listLocalIds", () => {
    it("reads the local id from both item shapes, ignoring the legacy access type", () => {
        expect(listLocalIds([1, { l: 2, a: 1 }, { l: 3 }])).toEqual([1, 2, 3]);
    });

    it("keeps local id 0", () => {
        expect(listLocalIds([0, { l: 0, a: 1 }])).toEqual([0, 0]);
    });

    it("drops items without an integer local id", () => {
        expect(listLocalIds([{ l: "2" }, { a: 1 }, 1.5, null, 4])).toEqual([4]);
    });

    it("returns undefined when nothing is readable", () => {
        expect(listLocalIds([{ a: 1 }])).toBeUndefined();
        expect(listLocalIds({ l: 1 })).toBeUndefined();
    });
});

describe("AccountSessionsCookie.extendLifetime", () => {
    const update = (value: string | undefined) => {
        const setCookie = vi.fn();
        const cookieStorage = {
            getCookie: () => value,
            setCookie,
        } as unknown as CookieStorage;
        new AccountSessionsCookie({
            cookieStorage,
            domain: "proton.me",
        }).extendLifetime();
        return setCookie;
    };

    it("writes the cookie again as it is, extending its lifetime", () => {
        expect(update("value")).toHaveBeenCalledWith({
            cookieName: "iaas",
            cookieValue: "value",
            cookieDomain: "proton.me",
            path: "/",
            expirationDate: "max",
        });
    });

    it("writes no cookie when there's none", () => {
        expect(update(undefined)).not.toHaveBeenCalled();
    });
});
