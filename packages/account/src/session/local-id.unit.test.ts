import { describe, it, expect } from "vitest";
import {
    getLocalIdBasename,
    getLocalIdFromPathname,
    getPathnameWithoutLocalId,
    getValidLocalId,
    LocalIdUrl,
} from "./local-id.ts";

describe("getValidLocalId", () => {
    it.each([
        ["0", 0],
        ["12", 12],
        ["007", 7],
        ["100000000", 100000000],
        ["100000001", undefined],
        ["-1", undefined],
        ["1.5", undefined],
        ["abc", undefined],
        ["", undefined],
        [undefined, undefined],
    ])("reads %o as %o", (value, localId) => {
        expect(getValidLocalId(value)).toBe(localId);
    });
});

describe("getLocalIdFromPathname", () => {
    it.each([
        ["/u/1/inbox", 1],
        ["u/1", 1],
        ["/u/1/", 1],
        ["/u/abc/inbox", undefined],
        ["/inbox/u/1", undefined],
        ["/user/1", undefined],
        ["//u/1/inbox", undefined],
    ])("reads %o as %o", (pathname, localId) => {
        expect(getLocalIdFromPathname(pathname)).toBe(localId);
    });
});

describe("getPathnameWithoutLocalId", () => {
    it.each([
        ["/u/1/inbox", "/inbox"],
        ["/u/1", "/"],
        ["/u/1/", "/"],
        ["/u", "/"],
        ["/u/", "/"],
        ["/inbox", "/inbox"],
        ["/user/1", "/user/1"],
        // Every leading /u/<localId>
        ["/u/1/u/2/inbox", "/inbox"],
        // Not a local id, only /u is dropped
        ["/u/abc/inbox", "/abc/inbox"],
        // Current behaviour, see docs/pending-decisions.md P13
        ["/u/007/inbox", "/07/inbox"],
        ["//u/1/inbox", "/inbox"],
    ])("turns %o into %o", (pathname, result) => {
        expect(getPathnameWithoutLocalId(pathname)).toBe(result);
    });
});

describe("getLocalIdBasename", () => {
    it.each([
        ["", 3, "/u/3"],
        ["", 0, "/u/0"],
        ["", undefined, ""],
        ["app", 3, "/app/u/3"],
        ["app", undefined, "app"],
        // Current behaviour: a basename starting with / doubles it
        ["/app", 3, "//app/u/3"],
    ] as const)("joins %o and %o into %o", (basename, localId, result) => {
        expect(getLocalIdBasename(basename, localId)).toBe(result);
    });
});

describe("LocalIdUrl.fromUrl", () => {
    it("splits the local id from the URL, keeping the rest", () => {
        const localIdUrl = LocalIdUrl.fromUrl(
            new URL("https://calendar.proton.me/u/2/week?date=1#selector=x"),
        );

        expect(localIdUrl.localId).toBe(2);
        expect(localIdUrl.basename).toBe("/u/2");
        expect(localIdUrl.url.href).toBe(
            "https://calendar.proton.me/week?date=1#selector=x",
        );
    });

    it("leaves a URL without a local id as it is", () => {
        const url = new URL("https://calendar.proton.me/login#selector=x");

        const localIdUrl = LocalIdUrl.fromUrl(url);

        expect(localIdUrl.localId).toBeUndefined();
        expect(localIdUrl.basename).toBe("");
        expect(localIdUrl.url.href).toBe(url.href);
        // A copy
        expect(localIdUrl.url).not.toBe(url);
    });
});
