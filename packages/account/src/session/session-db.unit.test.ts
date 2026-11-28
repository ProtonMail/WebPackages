import { describe, it, expect, beforeEach } from "vitest";
import "fake-indexeddb/auto";
import { openDB } from "idb";
import { SessionDb } from "./session-db.ts";
import { makeDbDto } from "../test-helpers.ts";
import type { SessionDbDto } from "./session-db.ts";

beforeEach(() => {
    indexedDB = new IDBFactory();
});

describe("SessionDb.save / get", () => {
    it("returns undefined for a missing localId", async () => {
        const db = new SessionDb();
        expect(await db.get(99)).toBeUndefined();
    });

    it("round-trips a saved session", async () => {
        const db = new SessionDb();
        const dto = makeDbDto(1);
        await db.save(dto);
        expect(await db.get(1)).toEqual(dto);
    });

    it("overwrites an existing entry on re-save", async () => {
        const db = new SessionDb();
        await db.save(makeDbDto(1, 1000));
        const updated = makeDbDto(1, 9999);
        await db.save(updated);
        expect(await db.get(1)).toEqual(updated);
    });
});

describe("SessionDb connections", () => {
    it("doesn't block a newer version of the DB from opening", async () => {
        const db = new SessionDb();
        await db.save(makeDbDto(1));
        await db.getAll();
        await db.setLastUsed(1, 9999);

        // E.g. a newer version of the app in another tab
        const result = await new Promise((resolve, reject) => {
            openDB("sessions", 2, { blocked: () => resolve("blocked") }).then(
                (upgraded) => {
                    upgraded.close();
                    resolve("opened");
                },
                reject,
            );
        });

        expect(result).toBe("opened");
    });
});

describe("SessionDb access type", () => {
    it("reads a session saved without an access type as a self session", async () => {
        const db = new SessionDb();
        const { accessTypeMask: _, ...data } = makeDbDto(1).data;
        await db.save({ ...makeDbDto(1), data } as unknown as SessionDbDto);

        expect((await db.get(1))?.data.accessTypeMask).toBe(0);
        expect((await db.getAllByLastUse())[0]?.data.accessTypeMask).toBe(0);
        expect((await db.getAll())[0]?.data.accessTypeMask).toBe(0);
    });

    it("keeps a saved access type", async () => {
        const db = new SessionDb();
        await db.save({
            ...makeDbDto(1),
            data: { ...makeDbDto(1).data, accessTypeMask: 1 },
        });

        expect((await db.get(1))?.data.accessTypeMask).toBe(1);
    });
});

describe("SessionDb.delete", () => {
    it("removes a saved session", async () => {
        const db = new SessionDb();
        const dto = makeDbDto(2);
        await db.save(dto);
        await db.delete(dto);
        expect(await db.get(2)).toBeUndefined();
    });

    it("is a no-op when the session does not exist", async () => {
        const db = new SessionDb();
        // Should not throw
        await expect(db.delete(makeDbDto(99))).resolves.toBeUndefined();
    });
});

describe("SessionDb.getAllByLastUse", () => {
    it("returns nothing when the store is empty", async () => {
        const db = new SessionDb();
        expect(await db.getAllByLastUse()).toEqual([]);
    });

    it("returns the sessions, the highest usedAt first", async () => {
        const db = new SessionDb();
        await db.save(makeDbDto(1, 100));
        await db.save(makeDbDto(2, 300));
        await db.save(makeDbDto(3, 200));
        const sessions = await db.getAllByLastUse();
        expect(sessions.map(({ data }) => data.localId)).toEqual([2, 3, 1]);
    });
});

describe("SessionDb.setLastUsed", () => {
    it("updates usedAt and persists the change", async () => {
        const db = new SessionDb();
        await db.save(makeDbDto(1, 1000));
        await db.setLastUsed(1, 9999);
        const loaded = await db.get(1);
        expect(loaded?.meta.usedAt).toBe(9999);
    });

    it("does not mutate other meta fields", async () => {
        const db = new SessionDb();
        await db.save(makeDbDto(1, 1000, 42));
        await db.setLastUsed(1, 9999);
        const loaded = await db.get(1);
        expect(loaded?.meta.persistedAt).toBe(42);
    });

    it("makes the session appear as last used", async () => {
        const db = new SessionDb();
        await db.save(makeDbDto(1, 100));
        await db.save(makeDbDto(2, 50));
        await db.setLastUsed(2, 9999);
        const [last] = await db.getAllByLastUse();
        expect(last?.data.localId).toBe(2);
    });

    it("doesn't bring back a deleted session", async () => {
        const db = new SessionDb();
        await db.setLastUsed(1, 9999);
        expect(await db.get(1)).toBeUndefined();
    });
});
