import { describe, it, expect, beforeEach, vi } from "vitest";
import "fake-indexeddb/auto";
import { openDB } from "idb";
import { SessionDb } from "./session-db.ts";
import { makeDbDto } from "../test-helpers.ts";
import type { SessionDbDto } from "./session-store.ts";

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

describe("SessionDb access type and source", () => {
    it("reads a session saved without them as a self session signed in with Proton", async () => {
        const db = new SessionDb();
        const { accessTypeMask: _, source: __, ...data } = makeDbDto(1).data;
        await db.save({ ...makeDbDto(1), data } as unknown as SessionDbDto);

        for (const dto of [
            await db.get(1),
            (await db.getAllByLastUse())[0],
            (await db.getAll())[0],
        ]) {
            expect(dto?.data).toMatchObject({ accessTypeMask: 0, source: 0 });
        }
    });

    it("keeps a saved access type and source", async () => {
        const db = new SessionDb();
        await db.save({
            ...makeDbDto(1),
            data: { ...makeDbDto(1).data, accessTypeMask: 1, source: 1 },
        });

        expect((await db.get(1))?.data).toMatchObject({
            accessTypeMask: 1,
            source: 1,
        });
    });
});

describe("SessionDb.delete", () => {
    it("removes a saved session", async () => {
        const db = new SessionDb();
        const dto = makeDbDto(2);
        await db.save(dto);
        await db.delete(dto, "signOut");
        expect(await db.get(2)).toBeUndefined();
    });

    it("is a no-op when the session does not exist", async () => {
        const db = new SessionDb();
        // Should not throw
        await expect(
            db.delete(makeDbDto(99), "signOut"),
        ).resolves.toBeUndefined();
    });
});

describe("SessionDb.on removed", () => {
    it("tells when a session is deleted, and waits for the listeners", async () => {
        const db = new SessionDb();
        const calls: string[] = [];
        db.on("removed", async (session) => {
            await Promise.resolve();
            calls.push(
                `removed ${session.localId} ${session.userId} ${session.reason}`,
            );
        });
        db.on("removed", () => {
            throw new Error("a listener's own failure");
        });
        await db.save(makeDbDto(2));

        await db.delete(makeDbDto(2), "unauthorized");
        calls.push("deleted");

        expect(calls).toEqual(["removed 2 user-2 unauthorized", "deleted"]);
    });

    it("tells when another user's session is saved over one, not the same user's", async () => {
        const db = new SessionDb();
        const listener = vi.fn();
        db.on("removed", listener);
        await db.save(makeDbDto(1));

        await db.save({
            ...makeDbDto(1),
            data: { ...makeDbDto(1).data, uid: "new" },
        });
        await db.setLastUsed(1, 2000);
        expect(listener).not.toHaveBeenCalled();

        await db.save({
            ...makeDbDto(1),
            data: { ...makeDbDto(1).data, userId: "other-user" },
        });
        // The session it replaced: the same user's, saved again as "new"
        expect(listener).toHaveBeenCalledExactlyOnceWith({
            localId: 1,
            userId: "user-1",
            uid: "new",
            reason: "replaced",
        });
    });

    it("stops telling once the listener is removed", async () => {
        const db = new SessionDb();
        const listener = vi.fn();
        const stop = db.on("removed", listener);
        await db.save(makeDbDto(1));

        stop();
        await db.delete(makeDbDto(1), "signOut");

        expect(listener).not.toHaveBeenCalled();
    });
});

describe("SessionDb.on saved", () => {
    it("tells when a session is saved, also again, not when it's used", async () => {
        const db = new SessionDb();
        const listener = vi.fn();
        db.on("saved", listener);

        await db.save(makeDbDto(1));
        await db.save({
            ...makeDbDto(1),
            data: { ...makeDbDto(1).data, uid: "new" },
        });
        await db.setLastUsed(1, 2000);

        expect(listener.mock.calls).toEqual([
            [{ localId: 1, userId: "user-1", uid: "uid-1" }],
            [{ localId: 1, userId: "user-1", uid: "new" }],
        ]);
    });

    it("stops telling once the listener is removed", async () => {
        const db = new SessionDb();
        const listener = vi.fn();
        db.on("saved", listener)();

        await db.save(makeDbDto(1));

        expect(listener).not.toHaveBeenCalled();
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

    it("gives the last used session's local id", async () => {
        const db = new SessionDb();
        expect(await db.getLastUsedLocalId()).toBeUndefined();
        await db.save(makeDbDto(1, 100));
        await db.save(makeDbDto(2, 50));
        await db.setLastUsed(2, 9999);
        expect(await db.getLastUsedLocalId()).toBe(2);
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
