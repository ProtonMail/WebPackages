import { describe, expect, it, vi } from "vitest";
import { decryptData, importKey } from "@protontech/crypto/subtle/aesGcm.ts";
import { LegacySessionStore } from "./legacy-session-store.ts";
import {
    clientKey,
    clientsSessions,
    listedLocalIds,
} from "./clients-sessions.fixture.ts";
import type { SessionDbDto } from "../session/session-store.ts";

/** localStorage with `entries` */
const makeStorage = (entries: [string, string][] = []) => {
    const items = new Map(entries);
    const storage = {
        get length() {
            return items.size;
        },
        key: (index: number) => [...items.keys()][index] ?? null,
        getItem: (key: string) => items.get(key) ?? null,
        setItem: (key: string, value: string) => {
            items.set(key, value);
        },
        removeItem: (key: string) => {
            items.delete(key);
        },
    } as Storage;
    return { storage, items };
};

const getLocalId = (storageKey: string) => Number(storageKey.slice(3));
const getKey = () => importKey(Uint8Array.fromBase64(clientKey));

/** A fixture's session, as the clients repo's reader reads it */
interface ClientsSession {
    localId: number;
    uid: string;
    userId: string;
    persistent: boolean;
    trusted: boolean;
    accessTypeMask: number;
    source: 0 | 1 | 2 | 3;
    persistedAt: number;
    payloadVersion: 1 | 2 | 3;
    offlineKeySalt?: string;
}

describe("LegacySessionStore, against the clients repo's own reader", () => {
    const store = new LegacySessionStore({
        storage: makeStorage(
            clientsSessions.map(({ storageKey, value }) => [storageKey, value]),
        ).storage,
    });

    it.each(clientsSessions.map((fixture) => [fixture.description, fixture]))(
        "reads %s as the clients repo does",
        async (_, { storageKey, expected }) => {
            const localId = getLocalId(storageKey);
            const dto = Number.isInteger(localId)
                ? await store.get(localId)
                : undefined;

            if (expected === null) {
                expect(dto).toBeUndefined();
                return;
            }
            const session = expected.legacySession as ClientsSession;
            expect(dto).toMatchObject({
                data: {
                    localId: session.localId,
                    uid: session.uid,
                    userId: session.userId,
                    persistent: session.persistent,
                    trusted: session.trusted,
                    accessTypeMask: session.accessTypeMask,
                    source: session.source,
                },
                meta: { persistedAt: session.persistedAt },
            });
            expect(dto?.data.legacy).toEqual({
                payloadVersion: session.payloadVersion,
                ...(session.offlineKeySalt && {
                    offlineKeySalt: session.offlineKeySalt,
                }),
            });
            if (dto === undefined) {
                throw new Error("expected a session");
            }
            const decrypted = store.decryptSecrets(await getKey(), dto.data);
            if (expected.decrypted === "error") {
                await expect(decrypted).rejects.toThrow();
                return;
            }
            expect(await decrypted).toEqual(expected.decrypted);
        },
    );

    it("lists what the clients repo lists, without the sessions it can't use", async () => {
        const usable = clientsSessions
            .filter(({ expected }) => expected !== null)
            .map(({ storageKey }) => getLocalId(storageKey));

        expect((await store.getAll()).map(({ data }) => data.localId)).toEqual(
            usable,
        );
        expect(listedLocalIds).toEqual(expect.arrayContaining(usable));
    });
});

describe("LegacySessionStore writes", () => {
    const decryptBlob = async (key: CryptoKey, blob: unknown) =>
        new TextDecoder().decode(
            await decryptData(
                key,
                Uint8Array.fromBase64(String(blob)),
                new TextEncoder().encode("session"),
            ),
        );

    it.each(
        clientsSessions
            .filter(({ description }) => description.startsWith("v3, today"))
            .map((fixture) => [fixture.description, fixture]),
    )(
        "%s, as the clients repo does",
        async (_, { storageKey, value, expected }) => {
            if (expected === null || expected.decrypted === "error") {
                throw new Error("expected a session");
            }
            const { storage, items } = makeStorage();
            const store = new LegacySessionStore({ storage });
            const key = await getKey();
            const session = expected.legacySession as ClientsSession;

            await store.save({
                data: {
                    localId: session.localId,
                    uid: session.uid,
                    userId: session.userId,
                    persistent: session.persistent,
                    trusted: session.trusted,
                    accessTypeMask: session.accessTypeMask,
                    source: session.source,
                    ...(await store.encryptSecrets(key, expected.decrypted)),
                },
                meta: { persistedAt: session.persistedAt, usedAt: 0 },
            });

            const { blob, ...written } = JSON.parse(
                items.get(storageKey) ?? "",
            ) as Record<string, unknown>;
            const { blob: clientsBlob, ...clientsWritten } = JSON.parse(
                value,
            ) as Record<string, unknown>;
            expect(written).toEqual(clientsWritten);
            expect(await decryptBlob(key, blob)).toBe(
                await decryptBlob(key, clientsBlob),
            );
        },
    );
});

describe("LegacySessionStore", () => {
    const makeDto = async (
        store: LegacySessionStore,
        localId: number,
        { userId = `user-${localId}`, persistedAt = 1000 } = {},
    ): Promise<SessionDbDto> => ({
        data: {
            localId,
            uid: `uid-${localId}`,
            userId,
            persistent: true,
            trusted: false,
            accessTypeMask: 0,
            source: 0,
            ...(await store.encryptSecrets(await getKey(), {
                keyPassword: `key-password-${localId}`,
            })),
        },
        meta: { persistedAt, usedAt: persistedAt },
    });

    it("reads back what it writes", async () => {
        const store = new LegacySessionStore({
            storage: makeStorage().storage,
        });
        const secrets = {
            keyPassword: "pässwörd ✓",
            offlineKey: { key: "b2ZmbGluZS1rZXk=", salt: "c2FsdA==" },
        };
        const dto = await makeDto(store, 4);
        await store.save({
            ...dto,
            data: {
                ...dto.data,
                ...(await store.encryptSecrets(await getKey(), secrets)),
            },
        });

        const saved = await store.get(4);
        expect(
            saved && (await store.decryptSecrets(await getKey(), saved.data)),
        ).toEqual(secrets);
    });

    it("puts the last used first, as `llid`, then the last saved", async () => {
        const { storage, items } = makeStorage();
        const store = new LegacySessionStore({ storage });
        for (const [localId, persistedAt] of [
            [1, 100],
            [2, 300],
            [3, 200],
        ] as const) {
            await store.save(await makeDto(store, localId, { persistedAt }));
        }

        await store.setLastUsed(1);
        await store.setLastUsed(9);

        expect(items.get("llid")).toBe("1");
        expect(
            (await store.getAllByLastUse()).map(({ data }) => data.localId),
        ).toEqual([1, 2, 3]);
    });

    it.each([
        ["4", 4],
        ["4abc", 4],
        ["-1", undefined],
        ["x", undefined],
        [undefined, undefined],
    ])(
        "reads llid %o as the last used local id %o, as the clients repo does",
        async (llid, expected) => {
            const store = new LegacySessionStore({
                storage: makeStorage(llid === undefined ? [] : [["llid", llid]])
                    .storage,
            });

            expect(await store.getLastUsedLocalId()).toBe(expected);
        },
    );

    it("deletes the session, and tells the listeners", async () => {
        const { storage, items } = makeStorage();
        const store = new LegacySessionStore({ storage });
        const listener = vi.fn();
        store.on("removed", listener);
        const dto = await makeDto(store, 4);
        await store.save(dto);

        await store.delete(dto, "signOut");

        expect([...items.keys()]).toEqual([]);
        expect(listener).toHaveBeenCalledExactlyOnceWith({
            localId: 4,
            userId: "user-4",
            uid: "uid-4",
            reason: "signOut",
        });
    });

    it("tells the listeners when another user's session is saved over one", async () => {
        const store = new LegacySessionStore({
            storage: makeStorage().storage,
        });
        const listener = vi.fn();
        store.on("removed", listener);
        await store.save(await makeDto(store, 4));

        await store.save(await makeDto(store, 4));
        expect(listener).not.toHaveBeenCalled();
        await store.save(await makeDto(store, 4, { userId: "other-user" }));

        expect(listener).toHaveBeenCalledExactlyOnceWith({
            localId: 4,
            userId: "user-4",
            uid: "uid-4",
            reason: "replaced",
        });
    });

    it("tells the listeners when a session is saved", async () => {
        const store = new LegacySessionStore({
            storage: makeStorage().storage,
        });
        const listener = vi.fn();
        store.on("saved", listener);

        await store.save(await makeDto(store, 4));
        await store.setLastUsed(4);

        expect(listener).toHaveBeenCalledExactlyOnceWith({
            localId: 4,
            userId: "user-4",
            uid: "uid-4",
        });
    });

    it("leaves alone a session in a payload version it can't read, e.g. a newer one", async () => {
        const entry = JSON.stringify({
            UID: "uid-4",
            UserID: "user-4",
            blob: "AAAA",
            payloadVersion: 4,
        });
        const { storage, items } = makeStorage([["ps-4", entry]]);
        const store = new LegacySessionStore({ storage });

        expect(await store.get(4)).toBeUndefined();
        expect(await store.getAll()).toEqual([]);
        expect(items.get("ps-4")).toBe(entry);
    });

    it("reads nothing when localStorage throws, e.g. blocked", async () => {
        const blocked = {
            get length(): number {
                throw new DOMException("denied", "SecurityError");
            },
            getItem: () => {
                throw new DOMException("denied", "SecurityError");
            },
        } as unknown as Storage;
        const store = new LegacySessionStore({ storage: blocked });

        expect(await store.get(1)).toBeUndefined();
        expect(await store.getAll()).toEqual([]);
    });
});
