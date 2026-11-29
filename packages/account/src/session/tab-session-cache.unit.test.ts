import { describe, it, expect, vi } from "vitest";
import { TabSessionCache } from "./tab-session-cache.ts";

const getStore = () => {
    const map = new Map<string, string>();
    return {
        // eslint-disable-next-line @typescript-eslint/require-await
        getItem: async (key: string) => map.get(key) ?? null,
        // eslint-disable-next-line @typescript-eslint/require-await
        setItem: async (key: string, value: string) => {
            map.set(key, value);
        },
        // eslint-disable-next-line @typescript-eslint/require-await
        removeItem: vi.fn(async (key: string) => {
            map.delete(key);
        }),
    };
};

function makeDto(localId: number, clientKey = "ck") {
    return { localId, clientKey };
}

describe("TabSessionCache.get", () => {
    it("returns undefined when storage is empty", async () => {
        const mem = new TabSessionCache(getStore());
        expect(await mem.get(1)).toBeUndefined();
    });

    it("returns the session when localId matches", async () => {
        const mem = new TabSessionCache(getStore());
        const dto = makeDto(1);
        await mem.save(dto);
        expect(await mem.get(1)).toEqual(dto);
    });

    it("returns the session when localId is undefined", async () => {
        const mem = new TabSessionCache(getStore());
        const dto = makeDto(1);
        await mem.save(dto);
        expect(await mem.get(undefined)).toEqual(dto);
    });

    it("returns only the local id and client key, also of a session an earlier version kept with its secrets", async () => {
        const store = getStore();
        await store.setItem(
            "session",
            JSON.stringify({ ...makeDto(1), keyPassword: "kp" }),
        );
        const mem = new TabSessionCache(store);
        expect(await mem.get(1)).toEqual(makeDto(1));
    });

    it("returns undefined when localId does not match the stored session", async () => {
        const mem = new TabSessionCache(getStore());
        await mem.save(makeDto(1));
        expect(await mem.get(99)).toBeUndefined();
    });

    it("returns undefined when the stored value is not valid JSON", async () => {
        const store = getStore();
        await store.setItem("session", "not-json{{{");
        const mem = new TabSessionCache(store);
        expect(await mem.get(undefined)).toBeUndefined();
    });

    it("calls removeItem to evict corrupted data", async () => {
        const store = getStore();
        await store.setItem("session", "not-json{{{");
        const mem = new TabSessionCache(store);
        await mem.get(undefined);
        expect(store.removeItem).toHaveBeenCalledWith("session");
    });
});

describe("TabSessionCache.save", () => {
    it("overwrites the previous session", async () => {
        const mem = new TabSessionCache(getStore());
        await mem.save(makeDto(1, "old-ck"));
        const next = makeDto(2, "new-ck");
        await mem.save(next);
        expect(await mem.get(2)).toEqual(next);
        expect(await mem.get(1)).toBeUndefined();
    });
});
