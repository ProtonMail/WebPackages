import { describe, expect, it } from "vitest";
import {
    decryptLegacySession,
    LegacySessionStorage,
} from "./legacy-session-storage.ts";
import {
    clientKey,
    clientsSessions,
    listedLocalIds,
} from "./clients-sessions.fixture.ts";
import {
    SessionAuthError,
    SessionErrorCode,
} from "../session/session-persistence.ts";
import { captureRejection } from "../test-helpers.ts";

/** localStorage with `entries` */
const makeStorage = (entries: [string, string][]) => {
    const items = new Map(entries);
    return {
        get length() {
            return items.size;
        },
        key: (index: number) => [...items.keys()][index] ?? null,
        getItem: (key: string) => items.get(key) ?? null,
    } as Storage;
};

const getLocalId = (storageKey: string) => Number(storageKey.slice(3));

describe("LegacySessionStorage, against the clients repo's own reader", () => {
    const legacySessionStorage = new LegacySessionStorage({
        storage: makeStorage(
            clientsSessions.map(({ storageKey, value }) => [storageKey, value]),
        ),
    });

    it.each(clientsSessions.map((fixture) => [fixture.description, fixture]))(
        "reads %s as the clients repo does",
        async (_, { storageKey, expected }) => {
            const localId = getLocalId(storageKey);
            const legacySession = Number.isInteger(localId)
                ? legacySessionStorage.get(localId)
                : undefined;

            if (expected === null) {
                expect(legacySession).toBeUndefined();
                return;
            }
            expect(legacySession).toEqual(expected.legacySession);
            if (legacySession === undefined) {
                return;
            }
            const decrypted = decryptLegacySession(legacySession, clientKey);
            if (expected.decrypted === "error") {
                const error = await captureRejection(decrypted);
                expect(error).toBeInstanceOf(SessionAuthError);
                expect(error).toMatchObject({
                    code: SessionErrorCode.Decryption,
                    localId,
                });
                return;
            }
            const {
                persistedAt: _persistedAt,
                blob: _blob,
                payloadVersion: _payloadVersion,
                offlineKeySalt: _offlineKeySalt,
                ...session
            } = { offlineKeySalt: undefined, ...expected.legacySession };
            expect(await decrypted).toEqual({
                ...session,
                ...expected.decrypted,
                clientKey,
            });
        },
    );

    it("lists what the clients repo lists, without the sessions it can't use", () => {
        const usable = clientsSessions
            .filter(({ expected }) => expected !== null)
            .map(({ storageKey }) => getLocalId(storageKey));

        expect(
            legacySessionStorage.list().map(({ localId }) => localId),
        ).toEqual(usable);
        expect(listedLocalIds).toEqual(expect.arrayContaining(usable));
    });
});

describe("decryptLegacySession", () => {
    it("rejects with Decryption with another client key", async () => {
        const [fixture] = clientsSessions;
        const legacySession = new LegacySessionStorage({
            storage: makeStorage([[fixture.storageKey, fixture.value]]),
        }).get(getLocalId(fixture.storageKey));
        if (legacySession === undefined) {
            throw new Error("expected a legacy session");
        }

        const error = await captureRejection(
            decryptLegacySession(legacySession, new Uint8Array(32).toBase64()),
        );

        expect(error).toBeInstanceOf(SessionAuthError);
        expect(error).toMatchObject({ code: SessionErrorCode.Decryption });
    });
});

describe("LegacySessionStorage without localStorage", () => {
    it("reads nothing when localStorage throws, e.g. blocked", () => {
        const blocked = {
            get length(): number {
                throw new DOMException("denied", "SecurityError");
            },
            getItem: () => {
                throw new DOMException("denied", "SecurityError");
            },
        } as unknown as Storage;
        const legacySessionStorage = new LegacySessionStorage({
            storage: blocked,
        });

        expect(legacySessionStorage.get(1)).toBeUndefined();
        expect(legacySessionStorage.list()).toEqual([]);
    });
});
